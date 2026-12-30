import type {
  LiveCharacteristic,
  LiveDevice,
  LiveGattServer,
  LiveService,
} from "./connection";

const FAKE_RR_BASE_MS = 680;
const FAKE_RR_SWING_MS = 45;
const FAKE_BREATH_HZ = 0.25;

class FakeHeartRateCharacteristic
  extends EventTarget
  implements LiveCharacteristic
{
  value: DataView | null = null;
  private timer: number | null = null;
  private running = false;
  private rrPhaseMs = 0;

  async startNotifications(): Promise<unknown> {
    if (this.running) return this;
    this.running = true;
    this.emitNext();
    return this;
  }

  async stopNotifications(): Promise<unknown> {
    this.running = false;
    if (this.timer !== null) {
      window.clearTimeout(this.timer);
      this.timer = null;
    }
    return this;
  }

  private emitNext(): void {
    if (!this.running) return;
    const seconds = this.rrPhaseMs / 1000;
    const rr = Math.max(
      300,
      Math.min(
        2000,
        FAKE_RR_BASE_MS +
          FAKE_RR_SWING_MS *
            Math.sin(2 * Math.PI * FAKE_BREATH_HZ * seconds),
      ),
    );
    this.rrPhaseMs += rr;
    const heartRate = Math.max(
      30,
      Math.min(220, Math.round(60000 / rr)),
    );
    const rawRr = Math.min(65535, Math.round((rr * 1024) / 1000));
    const buffer = new ArrayBuffer(4);
    const view = new DataView(buffer);
    view.setUint8(0, 0x16);
    view.setUint8(1, heartRate);
    view.setUint16(2, rawRr, true);
    this.value = view;
    this.dispatchEvent(new Event("characteristicvaluechanged"));
    this.timer = window.setTimeout(() => this.emitNext(), rr);
  }
}

class FakeHeartRateService implements LiveService {
  constructor(private readonly characteristic: LiveCharacteristic) {}
  async getCharacteristic(name: string): Promise<LiveCharacteristic> {
    if (name !== "heart_rate_measurement") {
      throw new Error("Unknown characteristic");
    }
    return this.characteristic;
  }
}

class FakeGattServer implements LiveGattServer {
  connected = false;
  private readonly characteristic = new FakeHeartRateCharacteristic();
  private readonly service = new FakeHeartRateService(this.characteristic);

  constructor(private readonly device: FakeHeartRateDevice) {}

  async connect(): Promise<LiveGattServer> {
    this.connected = true;
    return this;
  }

  disconnect(): void {
    if (!this.connected) return;
    this.connected = false;
    void this.characteristic.stopNotifications();
    this.device.dispatchEvent(new Event("gattserverdisconnected"));
  }

  async getPrimaryService(name: string): Promise<LiveService> {
    if (name !== "heart_rate") {
      throw new Error("Unknown service");
    }
    return this.service;
  }
}

export class FakeHeartRateDevice
  extends EventTarget
  implements LiveDevice
{
  name = "Fake band (demo)";
  readonly gatt: LiveGattServer;

  constructor() {
    super();
    this.gatt = new FakeGattServer(this);
  }
}

export function createFakeHeartRateDevice(): LiveDevice {
  return new FakeHeartRateDevice();
}
