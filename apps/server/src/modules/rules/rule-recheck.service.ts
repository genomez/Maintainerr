import { Injectable } from '@nestjs/common';
import { MediaServerFactory } from '../api/media-server/media-server.factory';
import { RuleCheck } from '../collections/rule-check';
import { RuleGroupDto } from './dtos/ruleGroup.dto';
import { ArrLookupCache } from './helpers/arr-lookup-cache';
import { RuleComparatorServiceFactory } from './helpers/rule.comparator.service';
import { RulesService } from './rules.service';

@Injectable()
export class RuleRecheckService extends RuleCheck {
  constructor(
    private readonly rulesService: RulesService,
    private readonly mediaServerFactory: MediaServerFactory,
    private readonly comparatorFactory: RuleComparatorServiceFactory,
  ) {
    super();
  }

  async stillMatches(
    collectionId: number,
    mediaServerId: string,
  ): Promise<boolean> {
    const group =
      await this.rulesService.getRuleGroupByCollectionId(collectionId);
    const rules = group && (await this.readRules(group.id));
    if (!group?.isActive || !group.useRules || !rules?.length) {
      throw new Error(`Collection ${collectionId} has no active rules`);
    }

    const mediaServer = await this.mediaServerFactory.getService();
    const item = await mediaServer.getMetadata(mediaServerId, {
      trashState: true,
    });
    if (!item) {
      throw new Error(`Media ${mediaServerId} could not be read`);
    }

    group.rules = rules;
    const result = await this.comparatorFactory
      .create()
      .executeRulesWithData(
        group as RuleGroupDto,
        [item],
        undefined,
        undefined,
        new ArrLookupCache(),
      );
    // A value that could not be read decides nothing, even when the other
    // rules are enough for a match.
    if (result.transientFailureMediaIds.size > 0) {
      throw new Error(`A rule value of media ${mediaServerId} was unreadable`);
    }
    // A save replaces the rules, so a read during one can miss some of them.
    if (
      JSON.stringify(await this.readRules(group.id)) !== JSON.stringify(rules)
    ) {
      throw new Error(`The rules of collection ${collectionId} changed`);
    }
    return result.data.some((match) => match.id === mediaServerId);
  }

  private async readRules(groupId: number) {
    const rules = await this.rulesService.getRules(groupId);
    return rules?.sort((left, right) => left.id - right.id);
  }
}
