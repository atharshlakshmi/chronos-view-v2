import { describe, expect, it } from 'vitest';
import {
  approxOffsetMinutes,
  atMinutesOfDay,
  formatAtOffset,
  formatOffset,
  minutesOfDay,
  utcOffsetMinutes,
} from './timeZone';

describe('timeZone', () => {
  it('includes daylight saving', () => {
    expect(utcOffsetMinutes('Europe/Helsinki', new Date('2021-06-14T12:00:00Z'))).toBe(180);
    expect(utcOffsetMinutes('Europe/Helsinki', new Date('2021-01-14T12:00:00Z'))).toBe(120);
    expect(utcOffsetMinutes('America/New_York', new Date('2021-01-14T12:00:00Z'))).toBe(-300);
  });

  it('formats offsets and local times', () => {
    expect(formatOffset(180)).toBe('UTC+3');
    expect(formatOffset(-210)).toBe('UTC−3:30');
    expect(formatAtOffset(new Date('2021-06-14T21:30:00Z'), 180)).toBe('2021-06-15 00:30');
    expect(approxOffsetMinutes(24.95)).toBe(120);
  });

  it('moves to a time of day on the same local day', () => {
    const at = new Date('2021-06-14T21:30:00Z'); // 00:30 on the 15th, local
    expect(minutesOfDay(at, 180)).toBe(30);
    const noon = atMinutesOfDay(at, 180, 12 * 60);
    expect(noon.toISOString()).toBe('2021-06-15T09:00:00.000Z');
  });
});
