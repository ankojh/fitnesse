export interface HeartRateMeasurement {
  heartRate: number;
  contactSupported: boolean;
  contactDetected: boolean;
  energyExpended: number | null;
  rrIntervals: number[];
}

function toDataView(
  input: ArrayBuffer | ArrayBufferView,
): DataView {
  if (input instanceof ArrayBuffer) return new DataView(input);
  return new DataView(input.buffer, input.byteOffset, input.byteLength);
}

export function parseHeartRateMeasurement(
  input: ArrayBuffer | ArrayBufferView,
): HeartRateMeasurement | null {
  const view = toDataView(input);
  if (view.byteLength < 1) return null;
  const flags = view.getUint8(0);
  const sixteenBit = (flags & 0x01) !== 0;
  const contactDetected = (flags & 0x02) !== 0;
  const contactSupported = (flags & 0x04) !== 0;
  const energyPresent = (flags & 0x08) !== 0;
  const rrPresent = (flags & 0x10) !== 0;

  let offset = 1;
  let heartRate: number;
  if (sixteenBit) {
    if (offset + 2 > view.byteLength) return null;
    heartRate = view.getUint16(offset, true);
    offset += 2;
  } else {
    if (offset + 1 > view.byteLength) return null;
    heartRate = view.getUint8(offset);
    offset += 1;
  }

  let energyExpended: number | null = null;
  if (energyPresent) {
    if (offset + 2 > view.byteLength) return null;
    energyExpended = view.getUint16(offset, true);
    offset += 2;
  }

  const rrIntervals: number[] = [];
  if (rrPresent) {
    if (offset + 2 > view.byteLength) return null;
    while (offset + 2 <= view.byteLength) {
      const raw = view.getUint16(offset, true);
      rrIntervals.push((raw * 1000) / 1024);
      offset += 2;
    }
    if (offset !== view.byteLength) return null;
  }

  return {
    heartRate,
    contactSupported,
    contactDetected,
    energyExpended,
    rrIntervals,
  };
}

export const parseHrm = parseHeartRateMeasurement;
export const parseHeartRate = parseHeartRateMeasurement;
