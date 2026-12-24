import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import {
  DAILY_REMOVAL_LIMIT,
  RemovalLimitService,
} from './removal-limit.service';
import { RemovalKeptError } from './removal-kept.error';

const mockDirectory = mkdtempSync(path.join(tmpdir(), 'removal-limit-'));

jest.mock('../../app/config/dataDir', () => ({
  get dataDir() {
    return mockDirectory;
  },
}));

describe('RemovalLimitService', () => {
  const file = path.join(mockDirectory, 'removals.json');
  const save = (value: unknown) => writeFileSync(file, JSON.stringify(value));
  const saved = () => JSON.parse(readFileSync(file, 'utf8'));
  let limit: RemovalLimitService;

  beforeEach(() => {
    jest
      .useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] })
      .setSystemTime(new Date(2026, 0, 15, 12));
    rmSync(file, { force: true });
    limit = new RemovalLimitService();
  });

  afterEach(() => jest.useRealTimers());
  afterAll(() => rmSync(mockDirectory, { recursive: true }));

  it('allows no removal on the day the count is missing, and ten the next', async () => {
    await expect(limit.assertRoom()).rejects.toThrow(RemovalKeptError);
    await expect(limit.take()).rejects.toThrow(RemovalKeptError);

    jest.setSystemTime(new Date(2026, 0, 16, 0, 1));
    for (let i = 0; i < DAILY_REMOVAL_LIMIT; i++) {
      await limit.assertRoom();
      await limit.take();
    }
    expect(saved()).toEqual({ day: '2026-01-16', count: DAILY_REMOVAL_LIMIT });
    await expect(limit.assertRoom()).rejects.toThrow(RemovalKeptError);
    await expect(new RemovalLimitService().take()).rejects.toThrow(
      RemovalKeptError,
    );
  });

  it.each([
    ['not an object', null],
    ['without a count', { day: '2026-01-15' }],
    ['with a negative count', { day: '2026-01-15', count: -1 }],
    ['on a day that does not exist', { day: '2025-02-30', count: 0 }],
    ['dated in the future', { day: '2026-01-16', count: 0 }],
  ])('refuses a file that is %s', async (label, value) => {
    save(value);
    await expect(limit.assertRoom()).rejects.toThrow('damaged');
    await expect(limit.take()).rejects.toThrow('damaged');
    expect(saved()).toEqual(value);
  });

  it('refuses a file that is not JSON', async () => {
    writeFileSync(file, '');
    await expect(limit.take()).rejects.toThrow();
  });
});
