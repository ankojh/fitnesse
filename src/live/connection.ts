import {
  LIVE_RECONNECT_DELAYS_SECONDS,
  LIVE_RECONNECT_MAX_MINUTES,
  LIVE_RECONNECT_STEADY_SECONDS,
} from "../../shared/constants";
import {
  parseHeartRateMeasurement,
  type HeartRateMeasurement,
} from "./hrm";

export interface LiveCharacteristic extends EventTarget {
  value: DataView | null;
  startNotifications(): Promise<unknown>;
  stopNotifications(): Promise<unknown>;
}

export interface LiveService {
  getCharacteristic(name: string): Promise<LiveCharacteristic>;
}

export interface LiveGattServer {
  connected: boolean;
  connect(): Promise<LiveGattServer>;
  disconnect(): void;
  getPrimaryService(name: string): Promise<LiveService>;
}

export interface LiveDevice extends EventTarget {
  name?: string | null;
  gatt: LiveGattServer;
}

export interface BluetoothApi {
  requestDevice(options: {
    filters: { services: string[] }[];
  }): Promise<LiveDevice>;
}

export type LiveConnectionStatus =
  | "idle"
  | "connecting"
  | "live"
  | "reconnecting"
  | "reconnect";

export interface LiveConnectionState {
  status: LiveConnectionStatus;
  deviceName: string | null;
  nextRetryAt: number | null;
  error: string | null;
}

export interface LiveConnectionCallbacks {
  onMeasurement(
    measurement: HeartRateMeasurement,
    receivedAt: number,
  ): void;
  onDiscontinuity(): void;
  onState(state: LiveConnectionState): void;
}

export interface LiveConnectionOptions {
  requestDevice?: () => Promise<LiveDevice>;
}

export function bluetoothAvailable(): boolean {
  return (
    typeof navigator !== "undefined" &&
    Boolean(
      (navigator as Navigator & { bluetooth?: BluetoothApi }).bluetooth,
    )
  );
}

export async function requestHeartRateDevice(): Promise<LiveDevice> {
  const bluetooth = (
    navigator as Navigator & { bluetooth?: BluetoothApi }
  ).bluetooth;
  if (!bluetooth) throw new Error("Bluetooth is not available");
  return await bluetooth.requestDevice({
    filters: [{ services: ["heart_rate"] }],
  });
}

export class LiveConnection {
  private device: LiveDevice | null = null;
  private characteristic: LiveCharacteristic | null = null;
  private retryTimer: number | null = null;
  private retryStartedAt: number | null = null;
  private retryIndex = 0;
  private generation = 0;
  private state: LiveConnectionState = {
    status: "idle",
    deviceName: null,
    nextRetryAt: null,
    error: null,
  };

  constructor(
    private readonly callbacks: LiveConnectionCallbacks,
    private readonly options: LiveConnectionOptions = {},
  ) {}

  getState(): LiveConnectionState {
    return this.state;
  }

  private setState(next: Partial<LiveConnectionState>): void {
    this.state = { ...this.state, ...next };
    this.callbacks.onState(this.state);
  }

  private async requestDevice(): Promise<LiveDevice> {
    if (this.options.requestDevice) {
      return await this.options.requestDevice();
    }
    return await requestHeartRateDevice();
  }

  async connect(): Promise<void> {
    if (this.state.status !== "idle") return;
    const session = ++this.generation;
    this.setState({
      status: "connecting",
      deviceName: null,
      nextRetryAt: null,
      error: null,
    });
    try {
      const device = await this.requestDevice();
      if (session !== this.generation) {
        this.releaseStaleSession(session, device, null);
        return;
      }
      this.device = device;
      device.addEventListener(
        "gattserverdisconnected",
        this.handleDisconnected,
      );
      await this.openAndSubscribe(session);
      if (session !== this.generation) return;
      this.retryStartedAt = null;
      this.retryIndex = 0;
      this.setState({
        status: "live",
        deviceName: device.name ?? null,
        nextRetryAt: null,
        error: null,
      });
    } catch (error) {
      if (session !== this.generation) return;
      if (this.retryStartedAt !== null) return;
      this.releaseDevice();
      const message =
        error instanceof Error && error.name === "NotFoundError"
          ? "No band selected."
          : "Couldn't connect to the band.";
      this.setState({
        status: "idle",
        deviceName: null,
        nextRetryAt: null,
        error: message,
      });
    }
  }

  async reconnect(): Promise<void> {
    if (!this.device) {
      await this.connect();
      return;
    }
    if (
      this.state.status === "connecting" ||
      this.state.status === "live" ||
      this.state.status === "reconnecting"
    ) {
      return;
    }
    const session = this.generation;
    this.setState({
      status: "connecting",
      nextRetryAt: null,
      error: null,
    });
    this.callbacks.onDiscontinuity();
    try {
      await this.openAndSubscribe(session);
      if (session !== this.generation) return;
      this.retryStartedAt = null;
      this.retryIndex = 0;
      this.setState({
        status: "live",
        deviceName: this.device.name ?? null,
        nextRetryAt: null,
        error: null,
      });
    } catch {
      if (session !== this.generation) return;
      this.setState({
        status: "reconnect",
        nextRetryAt: null,
        error: "Couldn't reconnect to the band.",
      });
    }
  }

  disconnect(): void {
    this.generation += 1;
    this.clearRetryTimer();
    this.retryStartedAt = null;
    this.retryIndex = 0;
    const characteristic = this.characteristic;
    this.characteristic = null;
    if (characteristic) {
      characteristic.removeEventListener(
        "characteristicvaluechanged",
        this.handleValue,
      );
      try {
        void characteristic.stopNotifications().catch(() => {});
      } catch {
        // The characteristic may already be gone.
      }
    }
    const device = this.device;
    this.device = null;
    if (device) {
      device.removeEventListener(
        "gattserverdisconnected",
        this.handleDisconnected,
      );
      try {
        if (device.gatt.connected) device.gatt.disconnect();
      } catch {
        // The device may already be disconnected.
      }
    }
    this.setState({
      status: "idle",
      deviceName: null,
      nextRetryAt: null,
      error: null,
    });
  }

  private releaseDevice(): void {
    const device = this.device;
    this.device = null;
    if (!device) return;
    device.removeEventListener(
      "gattserverdisconnected",
      this.handleDisconnected,
    );
    try {
      if (device.gatt.connected) device.gatt.disconnect();
    } catch {
      // Nothing left to release.
    }
  }

  private releaseStaleSession(
    session: number,
    device: LiveDevice,
    server: LiveGattServer | null,
  ): void {
    if (session === this.generation) return;
    const usedByNewerSession =
      this.generation > session && this.device === device;
    if (usedByNewerSession) return;
    try {
      if (server) {
        server.disconnect();
      } else if (device.gatt?.connected) {
        device.gatt.disconnect();
      }
    } catch {
      // The link may already be closing.
    }
  }

  private async openAndSubscribe(session: number): Promise<void> {
    const device = this.device;
    if (!device) throw new Error("No device");
    let server: LiveGattServer | null = null;
    let characteristic: LiveCharacteristic | null = null;
    try {
      server = await device.gatt.connect();
      if (session !== this.generation) {
        this.releaseStaleSession(session, device, server);
        server = null;
        throw new Error("Connection cancelled");
      }
      const service = await server.getPrimaryService("heart_rate");
      if (session !== this.generation) {
        this.releaseStaleSession(session, device, server);
        server = null;
        throw new Error("Connection cancelled");
      }
      characteristic =
        await service.getCharacteristic("heart_rate_measurement");
      if (session !== this.generation) {
        this.releaseStaleSession(session, device, server);
        server = null;
        throw new Error("Connection cancelled");
      }
      if (this.characteristic) {
        this.characteristic.removeEventListener(
          "characteristicvaluechanged",
          this.handleValue,
        );
      }
      this.characteristic = characteristic;
      characteristic.addEventListener(
        "characteristicvaluechanged",
        this.handleValue,
      );
      await characteristic.startNotifications();
      if (session !== this.generation) {
        characteristic.removeEventListener(
          "characteristicvaluechanged",
          this.handleValue,
        );
        this.releaseStaleSession(session, device, server);
        server = null;
        throw new Error("Connection cancelled");
      }
    } catch (error) {
      if (server !== null && session !== this.generation) {
        if (characteristic !== null) {
          characteristic.removeEventListener(
            "characteristicvaluechanged",
            this.handleValue,
          );
        }
        this.releaseStaleSession(session, device, server);
      }
      throw error;
    }
  }

  private handleValue = (event: Event): void => {
    const target = event.target as unknown as {
      value?: DataView | null;
    };
    const value = target?.value;
    if (!value) return;
    const measurement = parseHeartRateMeasurement(value);
    if (!measurement) return;
    this.callbacks.onMeasurement(measurement, Date.now());
  };

  private handleDisconnected = (): void => {
    if (!this.device) return;
    const characteristic = this.characteristic;
    this.characteristic = null;
    if (characteristic) {
      characteristic.removeEventListener(
        "characteristicvaluechanged",
        this.handleValue,
      );
    }
    this.callbacks.onDiscontinuity();
    if (this.retryStartedAt === null) {
      this.retryStartedAt = Date.now();
      this.retryIndex = 0;
    }
    this.setState({
      status: "reconnecting",
      nextRetryAt: null,
      error: null,
    });
    this.scheduleRetry();
  };

  private scheduleRetry(): void {
    if (this.retryTimer !== null) return;
    if (!this.device) return;
    const now = Date.now();
    if (this.retryStartedAt === null) this.retryStartedAt = now;
    const deadline =
      this.retryStartedAt +
      LIVE_RECONNECT_MAX_MINUTES * 60_000;
    if (now >= deadline) {
      this.setState({
        status: "reconnect",
        nextRetryAt: null,
      });
      return;
    }
    const delayMs =
      this.retryIndex < LIVE_RECONNECT_DELAYS_SECONDS.length
        ? LIVE_RECONNECT_DELAYS_SECONDS[this.retryIndex]! * 1000
        : LIVE_RECONNECT_STEADY_SECONDS * 1000;
    this.retryIndex += 1;
    const wait = Math.min(delayMs, Math.max(0, deadline - now));
    const session = this.generation;
    this.retryTimer = window.setTimeout(() => {
      this.retryTimer = null;
      void this.attemptReconnect(session);
    }, wait);
    this.setState({
      status: "reconnecting",
      nextRetryAt: now + wait,
    });
  }

  private async attemptReconnect(session: number): Promise<void> {
    if (session !== this.generation || !this.device) return;
    try {
      await this.openAndSubscribe(session);
      if (session !== this.generation) return;
      this.retryStartedAt = null;
      this.retryIndex = 0;
      this.setState({
        status: "live",
        deviceName: this.device.name ?? null,
        nextRetryAt: null,
        error: null,
      });
    } catch {
      if (session !== this.generation) return;
      if (
        this.retryStartedAt !== null &&
        Date.now() >=
          this.retryStartedAt +
            LIVE_RECONNECT_MAX_MINUTES * 60_000
      ) {
        this.setState({
          status: "reconnect",
          nextRetryAt: null,
        });
      } else {
        this.scheduleRetry();
      }
    }
  }

  private clearRetryTimer(): void {
    if (this.retryTimer !== null) {
      window.clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }
}
