import { Injectable } from '@nestjs/common';
import { constants } from 'fs';
import { access, open, readFile, rename } from 'fs/promises';
import path from 'path';
import { dataDir } from '../../app/config/dataDir';
import { RemovalKeptError } from './removal-kept.error';

export const DAILY_REMOVAL_LIMIT = 10;

interface DayCount {
  day: string;
  count: number;
}

const today = (): string => {
  const now = new Date();
  const two = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
};

const isCalendarDay = (day: string): boolean => {
  const date = new Date(day);
  return (
    !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === day
  );
};

/**
 * Counts removal attempts per local calendar day in a file, so a restart does
 * not reset the count and the database stays as the official version knows it.
 * Callers hold the rules/collections execution lock.
 */
@Injectable()
export class RemovalLimitService {
  private readonly file = path.join(dataDir, 'removals.json');

  /** Throws unless another removal is allowed today. */
  async assertRoom(): Promise<void> {
    await this.readToday();
  }

  /** Counts one attempt. Written to disk before the caller deletes anything. */
  async take(): Promise<void> {
    const { day, count } = await this.readToday();
    await this.write({ day, count: count + 1 });
  }

  private async readToday(): Promise<DayCount> {
    const day = today();
    if (!(await this.exists())) {
      // Lost or never there: what was removed today is unknown.
      await this.write({ day, count: DAILY_REMOVAL_LIMIT });
    }

    const saved = JSON.parse(
      await readFile(this.file, 'utf8'),
    ) as Partial<DayCount> | null;
    if (
      typeof saved?.day !== 'string' ||
      !isCalendarDay(saved.day) ||
      !Number.isInteger(saved.count) ||
      saved.count < 0 ||
      saved.day > day
    ) {
      throw new Error('removals.json is damaged or dated in the future');
    }

    const count = saved.day === day ? saved.count : 0;
    if (count >= DAILY_REMOVAL_LIMIT) {
      throw new RemovalKeptError(
        `the limit of ${DAILY_REMOVAL_LIMIT} removals a day is reached`,
      );
    }
    return { day, count };
  }

  private async exists(): Promise<boolean> {
    try {
      await access(this.file, constants.F_OK);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
  }

  private async write(value: DayCount): Promise<void> {
    const temporary = `${this.file}.tmp`;
    const handle = await open(temporary, 'w');
    try {
      await handle.writeFile(JSON.stringify(value));
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, this.file);
    // Without this a power cut can bring the old count back.
    const directory = await open(dataDir, 'r');
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  }
}
