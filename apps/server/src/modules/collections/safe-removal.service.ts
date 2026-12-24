import {
  MediaServerType,
  normalizeArrTagLabel,
  ServarrAction,
} from '@maintainerr/contracts';
import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import cacheManager from '../api/lib/cache';
import { PlexMapper } from '../api/media-server/plex/plex.mapper';
import { PlexApiService } from '../api/plex-api/plex-api.service';
import { SeerrApiService } from '../api/seerr-api/seerr-api.service';
import { RadarrApi } from '../api/servarr-api/helpers/radarr.helper';
import { ServarrService } from '../api/servarr-api/servarr.service';
import {
  TautulliApiService,
  TautulliMovieHistoryItem,
} from '../api/tautulli-api/tautulli-api.service';
import { MaintainerrLogger } from '../logging/logs.service';
import { Exclusion } from '../rules/entities/exclusion.entities';
import { RuleGroup } from '../rules/entities/rule-group.entities';
import { SettingsDataService } from '../settings/settings-data.service';
import { Collection } from './entities/collection.entities';
import {
  CollectionMedia,
  hasCollectionMediaManualMembership,
  hasCollectionMediaRuleMembership,
} from './entities/collection_media.entities';
import { RemovalKeptError } from './removal-kept.error';
import { RemovalLimitService } from './removal-limit.service';
import { RuleCheck } from './rule-check';

/** Keeps a movie in Radarr, whoever or whatever put it there. */
const PROTECTIVE_TAG = 'save';
const LOOK_BACK_DAYS = 180;
const CHECK_TIMEOUT_MS = 180_000;

interface Setup {
  collection: Collection;
  radarr: RadarrApi;
}

/** One movie, as Plex and Radarr agree on it. */
interface Target {
  mediaServerId: string;
  /** The oldest moment a play or request still counts as recent. */
  since: number;
  guid: string;
  plexAgentId: string;
  externalIds: string[];
  tmdbId: number;
  radarrId: number;
  title: string;
  year?: number;
  file: string;
}

interface Watchlist {
  username: string;
  ids: Set<string>;
}

/** The two reads that answer for every movie; a report shares them. */
interface SharedReads {
  plays?: Promise<TautulliMovieHistoryItem[]>;
  watchlists?: Promise<Watchlist[]>;
}

/** Runs one check; decides what a reason to keep, or a failed read, does. */
type Step = <T>(
  what: string,
  check: () => Promise<T>,
) => Promise<T | undefined>;

export interface RemovalReport {
  setup: string[];
  members: { mediaServerId: string; title?: string; keep: string[] }[];
}

const keep = (reason: string): never => {
  throw new RemovalKeptError(reason);
};

const lastTwoSegments = (filePath: string): string =>
  filePath.split('\\').join('/').split('/').slice(-2).join('/');

const isLetterOrDigit = /[\p{L}\p{N}]/u;

const comparableTitle = (title: string): string => {
  const plain = [...title.normalize('NFKD').toLowerCase()]
    .filter((character) => isLetterOrDigit.test(character))
    .join('');
  return plain || title.trim();
};

/** `imdb://tt1` for both `imdb://tt1` and the legacy agent's spelling of it. */
const externalId = (guid: string): string | undefined => {
  const [scheme, rest] = guid.split('://');
  const id = rest?.split('?')[0].split('/')[0];
  if (!id) return undefined;
  const agent = scheme.slice(scheme.lastIndexOf('.') + 1);
  if (agent === 'imdb') return `imdb://${id}`;
  if (agent === 'tmdb' || agent === 'themoviedb') return `tmdb://${id}`;
  return undefined;
};

/**
 * The only way this build removes files: one movie, through Radarr, after
 * everything that could be a reason to keep it was read again. Whatever cannot
 * be read is a reason to keep it.
 */
@Injectable()
export class SafeRemovalService {
  constructor(
    @InjectRepository(Collection)
    private readonly collectionRepo: Repository<Collection>,
    @InjectRepository(CollectionMedia)
    private readonly collectionMediaRepo: Repository<CollectionMedia>,
    @InjectRepository(Exclusion)
    private readonly exclusionRepo: Repository<Exclusion>,
    @InjectRepository(RuleGroup)
    private readonly ruleGroupRepo: Repository<RuleGroup>,
    private readonly settings: SettingsDataService,
    private readonly servarr: ServarrService,
    private readonly plexApi: PlexApiService,
    private readonly tautulliApi: TautulliApiService,
    private readonly seerrApi: SeerrApiService,
    private readonly limit: RemovalLimitService,
    private readonly moduleRef: ModuleRef,
    private readonly logger: MaintainerrLogger,
  ) {
    logger.setContext(SafeRemovalService.name);
  }

  /**
   * Removes a list's movie and its files.
   *
   * @throws RemovalKeptError with the reason when the movie stays, and any
   * other error when Radarr did not confirm the removal.
   */
  async remove(collectionId: number, mediaServerId: string): Promise<void> {
    if (process.env.REMOVALS !== 'on') {
      keep('removals are turned off');
    }
    const deadline = performance.now() + CHECK_TIMEOUT_MS;
    const step = this.stopAtFirstReason;
    await step('the daily limit', () => this.limit.assertRoom());

    const readRules = () =>
      step('the rules of the list', () => this.rules.version(collectionId));
    const rules = await readRules();
    const { setup, target } = await step('the movie', () =>
      this.withinTime(this.check(collectionId, mediaServerId)),
    );

    await step('the daily limit', () => this.limit.take());
    // Last, so that a save during any of the above still counts.
    if ((await readRules()) !== rules) {
      keep('the rules of the list changed while it was checked');
    }
    // What was read first is too old by now to delete on.
    if (performance.now() >= deadline) {
      keep('the check took too long');
    }
    this.logger.log(
      `Removing '${target.title}' (TMDB ID ${target.tmdbId}) through Radarr`,
    );
    try {
      await setup.radarr.deleteMovieOnce(
        target.radarrId,
        setup.collection.listExclusions,
      );
    } catch (error) {
      // It can finish after the request gave up, so Radarr has the last word.
      this.logger.debug(error);
    }
    if ((await setup.radarr.getMovieByTmdbId(target.tmdbId)) !== null) {
      throw new Error(`Radarr did not confirm removing '${target.title}'`);
    }
  }

  /** Every reason to keep each of a list's movies. Changes nothing. */
  async report(collectionId: number): Promise<RemovalReport> {
    const report: RemovalReport = { setup: [], members: [] };
    const setup = await this.readSetup(
      collectionId,
      this.collectReasons(report.setup),
    );
    if (!setup) return report;

    const shared: SharedReads = {};
    this.forgetCachedReads();
    const members = await this.collectionMediaRepo.find({
      where: { collectionId },
    });
    for (const { mediaServerId } of members) {
      const reasons: string[] = [];
      const step = this.collectReasons(reasons);
      const target = await step('the movie', () =>
        this.withinTime(this.readTarget(setup, mediaServerId, step)),
      );
      if (target) {
        await step('the movie', () =>
          this.withinTime(this.checkUse(setup, target, step, shared)),
        );
      }
      report.members.push({
        mediaServerId,
        title: target?.title,
        keep: reasons,
      });
    }
    return report;
  }

  private async check(
    collectionId: number,
    mediaServerId: string,
  ): Promise<{ setup: Setup; target: Target }> {
    const step = this.stopAtFirstReason;
    const before = await this.readTarget(
      await this.readSetup(collectionId, step),
      mediaServerId,
      step,
    );

    this.forgetCachedReads();
    await this.checkUse(
      await this.readSetup(collectionId, step),
      before,
      step,
      {},
    );

    // Those reads take a while: what is quick to change is read once more.
    const setup = await this.readSetup(collectionId, step);
    const target = await this.readTarget(setup, mediaServerId, step);
    if (
      target.radarrId !== before.radarrId ||
      target.guid !== before.guid ||
      target.file !== before.file
    ) {
      keep('the movie changed while it was checked');
    }
    return { setup, target };
  }

  /** Problems with the list itself, which keep all of its movies. */
  private async readSetup(
    collectionId: number,
    step: Step,
  ): Promise<Setup | undefined> {
    const collection = await step('the list', async () => {
      const found = await this.collectionRepo.findOne({
        where: { id: collectionId },
      });
      if (!found) throw new Error(`No collection ${collectionId}`);
      return found;
    });
    if (!collection) return undefined;

    await step('the list', async () => {
      if (collection.arrAction !== ServarrAction.DELETE) {
        keep('the action of the list is not Delete');
      }
    });
    return step('the Radarr server of the list', async () => {
      if (
        collection.type !== 'movie' ||
        collection.mediaServerType !== MediaServerType.PLEX ||
        !collection.radarrSettingsId ||
        collection.additionalArrSettingsIds?.length
      ) {
        keep('only a list of Plex movies on one Radarr server can remove');
      }
      const server = await this.settings.getRadarrSetting(
        collection.radarrSettingsId,
      );
      if (!server || !('exclusionTag' in server)) {
        throw new Error('Radarr setting unreadable');
      }
      // An exclusion has to write the tag that is checked below.
      if (normalizeArrTagLabel(server.exclusionTag ?? '') !== PROTECTIVE_TAG) {
        keep(`the exclusion tag of Radarr is not '${PROTECTIVE_TAG}'`);
      }
      return {
        collection,
        radarr: await this.servarr.getRadarrApiClient(
          collection.radarrSettingsId,
        ),
      };
    });
  }

  /** The quick checks: is this still that movie, on this list, and idle. */
  private async readTarget(
    { collection, radarr }: Setup,
    mediaServerId: string,
    step: Step,
  ): Promise<Target | undefined> {
    const member = await step('the list membership', async () => {
      const found = await this.collectionMediaRepo.findOne({
        where: { collectionId: collection.id, mediaServerId },
      });
      if (!found) keep('it is no longer on the list');
      return found;
    });
    await step('the list membership', async () => {
      if (!member) return;
      if (
        hasCollectionMediaManualMembership(member) ||
        !hasCollectionMediaRuleMembership(member)
      ) {
        keep('it was added to the list by hand');
      }
      if (member.ruleEvaluationFailed) {
        keep('the last rule run could not read it');
      }
    });

    await step('the exclusions', async () => {
      const [exclusions, group] = await Promise.all([
        this.exclusionRepo.find({ where: { mediaServerId } }),
        this.ruleGroupRepo.findOne({ where: { collectionId: collection.id } }),
      ]);
      if (!group) throw new Error(`No rule group for list ${collection.id}`);
      if (
        exclusions.some(
          ({ ruleGroupId }) => ruleGroupId == null || ruleGroupId === group.id,
        )
      ) {
        keep('it is excluded');
      }
    });

    const plex = await step('the movie in Plex', async () => {
      const item = await this.plexApi.getMetadata(mediaServerId, false);
      if (String(item?.ratingKey) !== mediaServerId) {
        throw new Error(`Plex did not answer for ${mediaServerId}`);
      }
      if (item.type !== 'movie') keep('it is not a movie in Plex');
      if (item.deletedAt != null) keep('it is in the Plex trash');
      const plexAgentId = PlexMapper.extractPlexAgentId(item.guid);
      const externalIds = (item.Guid ?? [])
        .map(({ id }) => externalId(id))
        .filter((id) => id !== undefined);
      const tmdbIds = externalIds.filter((id) => id.startsWith('tmdb://'));
      const tmdbId = Number(tmdbIds[0]?.slice('tmdb://'.length));
      if (
        !item.guid.startsWith('plex://movie/') ||
        !plexAgentId ||
        tmdbIds.length !== 1 ||
        !Number.isInteger(tmdbId) ||
        tmdbId <= 0
      ) {
        keep('Plex does not know which movie it is');
      }
      const parts = (item.Media ?? []).flatMap(({ Part }) => Part ?? []);
      if (item.Media?.length !== 1 || parts.length !== 1 || !parts[0].file) {
        keep('Plex does not have exactly one file for it');
      }
      return { item, plexAgentId, externalIds, tmdbId, file: parts[0].file };
    });
    if (!plex) return undefined;

    await step('what is playing', async () => {
      const playing = await this.plexApi.getActiveSessionsOrThrow();
      if (
        playing.some(
          ({ ratingKey, guid }) =>
            String(ratingKey) === mediaServerId || guid === plex.item.guid,
        )
      ) {
        keep('it is playing');
      }
    });

    const movie = await step('the movie in Radarr', async () => {
      const found = await radarr.getMovieByTmdbId(plex.tmdbId);
      if (found === undefined) throw new Error('Radarr did not answer');
      if (
        found?.tmdbId !== plex.tmdbId ||
        !Number.isInteger(found.id) ||
        found.id <= 0 ||
        (member?.tmdbId && member.tmdbId !== plex.tmdbId)
      ) {
        keep('Radarr and Plex do not mean the same movie');
      }
      if (
        !found.movieFile?.path ||
        lastTwoSegments(found.movieFile.path) !== lastTwoSegments(plex.file)
      ) {
        keep('Radarr and Plex do not have the same file');
      }
      return found;
    });
    await step('the tags in Radarr', async () => {
      if (!movie) return;
      const tags = await radarr.getTags();
      const protective = tags?.filter(
        ({ label }) => label?.toLowerCase() === PROTECTIVE_TAG,
      );
      if (
        !protective?.length ||
        !protective.every(({ id }) => Number.isInteger(id)) ||
        !Array.isArray(movie.tags) ||
        !movie.tags.every((id) => Number.isInteger(id))
      ) {
        throw new Error(`Tag '${PROTECTIVE_TAG}' could not be checked`);
      }
      if (protective.some(({ id }) => movie.tags.includes(id))) {
        keep(`it has the tag '${PROTECTIVE_TAG}' in Radarr`);
      }
    });
    if (!member || !movie) return undefined;

    const lookBack = new Date();
    lookBack.setDate(lookBack.getDate() - LOOK_BACK_DAYS);
    const since = Math.min(
      lookBack.getTime(),
      new Date(member.addDate).getTime(),
    );
    if (Number.isNaN(since)) keep('the day it joined the list is unknown');
    return {
      mediaServerId,
      since,
      guid: plex.item.guid,
      plexAgentId: plex.plexAgentId,
      externalIds: plex.externalIds,
      tmdbId: plex.tmdbId,
      radarrId: movie.id,
      title: plex.item.title,
      year: plex.item.year,
      file: plex.file,
    };
  }

  /** The slower checks: does anyone use or want it, and do the rules agree. */
  private async checkUse(
    { collection }: Setup,
    target: Target,
    step: Step,
    shared: SharedReads,
  ): Promise<void> {
    await step('the requests', () => this.checkRequests(target));
    await step('the play history', async () => {
      shared.plays ??= this.tautulliApi.getAllMoviePlays();
      await this.checkPlays(target, await shared.plays);
    });
    await step('the Watchlists', async () => {
      shared.watchlists ??= this.readWatchlists();
      const holder = (await shared.watchlists).find(({ ids }) =>
        ids.has(target.plexAgentId),
      );
      if (holder) keep(`it is on the Watchlist of ${holder.username}`);
    });
    await step('the rules of the list', async () => {
      if (
        !(await this.rules.stillMatches(collection.id, target.mediaServerId))
      ) {
        keep('the rules of the list no longer match it');
      }
    });
  }

  private async checkRequests({ tmdbId, since }: Target): Promise<void> {
    const movie = await this.seerrApi.getMovie(tmdbId, { fresh: true });
    if (movie?.id !== tmdbId) throw new Error('Seerr did not answer');
    if (!movie.mediaInfo) return;
    const { requests } = movie.mediaInfo;
    if (!Array.isArray(requests)) throw new Error('Seerr sent no requests');
    for (const { createdAt } of requests) {
      const created = Date.parse(createdAt);
      if (Number.isNaN(created)) throw new Error('A request has no date');
      if (created >= since) keep('it was requested recently');
    }
  }

  /**
   * The rules count plays by Plex id, which changes when a file is replaced,
   * so the whole history is searched for the movie itself.
   */
  private async checkPlays(
    target: Target,
    history: TautulliMovieHistoryItem[],
  ): Promise<void> {
    const title = comparableTitle(target.title);
    const plays = history.filter((play) => {
      const legacyId = externalId(play.guid ?? '');
      return (
        String(play.rating_key) === target.mediaServerId ||
        play.guid === target.guid ||
        (legacyId !== undefined && target.externalIds.includes(legacyId)) ||
        // Sources disagree by a year now and then.
        (comparableTitle(play.title) === title &&
          (!play.year ||
            !target.year ||
            Math.abs(play.year - target.year) <= 1))
      );
    });
    if (
      plays.some(
        ({ date, started, stopped }) =>
          Math.max(date, started, stopped) * 1000 >= target.since,
      )
    ) {
      keep('it was played recently');
    }
    if (
      plays.some(
        ({ rating_key }) => String(rating_key) !== target.mediaServerId,
      )
    ) {
      keep('it has plays under another Plex ID, which the rules do not see');
    }

    // The same read the rules make next, so they judge what was checked here.
    const seenByRules = await this.tautulliApi.getHistory({
      rating_key: target.mediaServerId,
    });
    if (!seenByRules) throw new Error('Tautulli did not answer');
    const viewers = (rows: { user_id: number }[]) =>
      [...new Set(rows.map(({ user_id }) => user_id))].sort().join();
    const newest = (rows: { stopped: number }[]) =>
      Math.max(0, ...rows.map(({ stopped }) => stopped));
    // Tautulli joins a resumed play into one row and says how many it holds.
    const counted = seenByRules.reduce(
      (total, { group_count }) => total + Number(group_count ?? 1),
      0,
    );
    if (
      viewers(seenByRules) !== viewers(plays) ||
      newest(seenByRules) !== newest(plays) ||
      counted !== plays.length
    ) {
      throw new Error('Tautulli answers the same question in two ways');
    }
  }

  /** Every Watchlist Plex shares; the required ones have to be among them. */
  private async readWatchlists(): Promise<Watchlist[]> {
    const required = new Set(
      (process.env.REMOVAL_WATCHLIST_USERS ?? '')
        .split(',')
        .map((name) => name.trim().toLowerCase())
        .filter((name) => name),
    );
    const owner = await this.plexApi.getOwnerDataFromPlexTv();
    if (!owner?.username) throw new Error('plex.tv did not name the owner');
    if (required.size < 2 || !required.has(owner.username.toLowerCase())) {
      keep('REMOVAL_WATCHLIST_USERS has to name the Plex owner and one more');
    }

    const users = await this.plexApi.getCorrectedUsers();
    const shared = await this.plexApi.getAllUsersFromPlexTvOrThrow();
    // An account plex.tv does not know has no Watchlist. One it does know has
    // to be among the users, with the id its Watchlist is read by.
    const known = new Set(
      users.filter(({ uuid }) => uuid).map(({ plexId }) => plexId),
    );
    if (!shared.every(({ $ }) => known.has(Number($?.id)))) {
      throw new Error('plex.tv and Plex do not agree on the users');
    }
    const watchlists: Watchlist[] = [];
    for (const { uuid, username } of users) {
      if (!uuid) continue;
      const entries = await this.plexApi.getWatchlistIdsForUser(uuid, username);
      if (entries === undefined) {
        throw new Error(`Watchlist of ${username} unreadable`);
      }
      if (entries) {
        watchlists.push({
          username,
          ids: new Set(entries.map(({ id }) => id)),
        });
      }
    }

    const read = new Set(
      watchlists.map(({ username }) => username?.toLowerCase()),
    );
    if ([...required].some((name) => !read.has(name))) {
      keep('a required Watchlist could not be read');
    }
    return watchlists;
  }

  private get rules(): RuleCheck {
    return this.moduleRef.get(RuleCheck, { strict: false });
  }

  private forgetCachedReads(): void {
    cacheManager.flushAll();
    // Not part of flushAll.
    cacheManager.getCache('plexwatchhistory').flush();
  }

  private async withinTime<T>(work: Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout;
    try {
      return await Promise.race([
        work,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('The removal check took too long')),
            CHECK_TIMEOUT_MS,
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  private readonly stopAtFirstReason: Step = async (what, check) => {
    try {
      return await check();
    } catch (error) {
      throw this.asReason(what, error);
    }
  };

  private collectReasons(reasons: string[]): Step {
    return async (what, check) => {
      try {
        return await check();
      } catch (error) {
        reasons.push(this.asReason(what, error).message);
        return undefined;
      }
    };
  }

  private asReason(what: string, error: unknown): RemovalKeptError {
    if (error instanceof RemovalKeptError) return error;
    this.logger.debug(error);
    return new RemovalKeptError(`${what} could not be checked`);
  }
}
