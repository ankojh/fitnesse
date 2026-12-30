import { describe, expect, it } from "vitest";
import { dayBounds, shiftAt, type DayBounds } from "../worker/lib/time";

const hours = (start: number, end: number) => (end - start) / 3_600_000;

const shiftSettings = {
  timeZone: "America/New_York",
  workDays: [1],
  workStart: "22:00",
  workEnd: "06:00",
};

const overnightShift: DayBounds = {
  start: Date.UTC(2026, 0, 6, 3, 0),
  end: Date.UTC(2026, 0, 6, 11, 0),
};

type TimeCase =
  | {
      check: "dayBounds";
      date: string;
      timeZone: string;
      start: number;
      end: number;
      lengthHours: number;
    }
  | {
      check: "shiftAt";
      at: number;
      expected: DayBounds | null;
    };

const timeTable: TimeCase[] = [
  {
    check: "dayBounds",
    date: "2026-03-08",
    timeZone: "America/New_York",
    start: Date.UTC(2026, 2, 8, 5, 0),
    end: Date.UTC(2026, 2, 9, 4, 0),
    lengthHours: 23,
  },
  {
    check: "dayBounds",
    date: "2026-11-01",
    timeZone: "America/New_York",
    start: Date.UTC(2026, 10, 1, 4, 0),
    end: Date.UTC(2026, 10, 2, 5, 0),
    lengthHours: 25,
  },
  {
    check: "dayBounds",
    date: "2026-03-08",
    timeZone: "Asia/Kolkata",
    start: Date.UTC(2026, 2, 7, 18, 30),
    end: Date.UTC(2026, 2, 8, 18, 30),
    lengthHours: 24,
  },
  {
    check: "shiftAt",
    at: Date.UTC(2026, 0, 6, 4, 0),
    expected: overnightShift,
  },
  {
    check: "shiftAt",
    at: Date.UTC(2026, 0, 6, 10, 59),
    expected: overnightShift,
  },
  {
    check: "shiftAt",
    at: Date.UTC(2026, 0, 6, 11, 0),
    expected: null,
  },
];

describe("time", () => {
  it("matches the day bounds and overnight shift table", () => {
    for (const row of timeTable) {
      if (row.check === "dayBounds") {
        const bounds = dayBounds(row.date, row.timeZone);
        expect(bounds).toEqual({ start: row.start, end: row.end });
        expect(hours(bounds.start, bounds.end)).toBe(row.lengthHours);
      } else {
        expect(shiftAt(row.at, shiftSettings)).toEqual(row.expected);
      }
    }
  });
});
