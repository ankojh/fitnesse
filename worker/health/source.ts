import type { ScopeGroup } from "../../shared/types";

export interface MinutePoint {
  minute: number;
  hr?: number;
  steps?: number;
}

export interface NightPoint {
  date: string;
  sleepStart?: number;
  sleepEnd?: number;
  asleepMin?: number;
  awakeMin?: number;
  hrvMs?: number;
  rhr?: number;
  respRate?: number;
  spo2Avg?: number;
  tempDeltaC?: number;
  tempSdC?: number;
}

export interface DeviceInfo {
  name: string | null;
  battery: number | null;
  syncedAt: number | null;
}

export interface HealthSource {
  granted: Set<ScopeGroup>;
  heartRate(fromMinute: number, toMinute: number): Promise<MinutePoint[]>;
  steps(fromMinute: number, toMinute: number): Promise<MinutePoint[]>;
  nights(fromDate: string, toDate: string): Promise<NightPoint[]>;
  device(): Promise<DeviceInfo | null>;
}
