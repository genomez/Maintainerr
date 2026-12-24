import { Mocked, TestBed } from '@suites/unit';
import { createMediaItem } from '../../../test/utils/data';
import { MediaServerFactory } from '../api/media-server/media-server.factory';
import { RuleComparatorServiceFactory } from './helpers/rule.comparator.service';
import { RuleRecheckService } from './rule-recheck.service';
import { RulesService } from './rules.service';

describe('RuleRecheckService', () => {
  const item = createMediaItem({ id: '100', type: 'movie' });
  let service: RuleRecheckService;
  let rulesService: Mocked<RulesService>;
  let getMetadata: jest.Mock;
  let result: { data: unknown[]; transientFailureMediaIds: Set<string> };

  beforeEach(async () => {
    const { unit, unitRef } =
      await TestBed.solitary(RuleRecheckService).compile();
    service = unit;
    rulesService = unitRef.get(RulesService);
    rulesService.getRuleGroupByCollectionId.mockResolvedValue({
      id: 9,
      isActive: true,
      useRules: true,
    } as any);
    rulesService.getRules.mockResolvedValue([{ id: 1 }] as any);
    getMetadata = jest.fn().mockResolvedValue(item);
    unitRef
      .get(MediaServerFactory)
      .getService.mockResolvedValue({ getMetadata } as any);
    result = { data: [item], transientFailureMediaIds: new Set() };
    unitRef.get(RuleComparatorServiceFactory).create.mockReturnValue({
      executeRulesWithData: jest.fn(async () => result),
    } as any);
  });

  it('answers whether the rules match', async () => {
    await expect(service.stillMatches(5, '100')).resolves.toBe(true);
    result.data = [];
    await expect(service.stillMatches(5, '100')).resolves.toBe(false);
  });

  it('gives saved rules another version', async () => {
    rulesService.getRules.mockResolvedValue([{ id: 2 }, { id: 1 }] as any);
    const version = await service.version(5);
    rulesService.getRules.mockResolvedValue([{ id: 1 }, { id: 2 }] as any);
    await expect(service.version(5)).resolves.toBe(version);
    rulesService.getRules.mockResolvedValue([{ id: 1 }, { id: 3 }] as any);
    await expect(service.version(5)).resolves.not.toBe(version);
    rulesService.getRules.mockResolvedValue([]);
    await expect(service.version(5)).rejects.toThrow();
  });

  it.each([
    [
      'a value was unreadable, even on a match',
      () => (result.transientFailureMediaIds = new Set(['100'])),
    ],
    ['the item is unreadable', () => getMetadata.mockResolvedValue(undefined)],
    [
      'the rules are unreadable',
      () => rulesService.getRules.mockResolvedValue(undefined),
    ],
    ['there are no rules', () => rulesService.getRules.mockResolvedValue([])],
    [
      'the group is inactive',
      () =>
        rulesService.getRuleGroupByCollectionId.mockResolvedValue({
          id: 9,
          isActive: false,
          useRules: true,
        } as any),
    ],
  ])('throws when %s', async (label, change) => {
    change();
    await expect(service.stillMatches(5, '100')).rejects.toThrow();
  });
});
