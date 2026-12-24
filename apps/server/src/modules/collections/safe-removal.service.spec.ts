import { MediaServerType, ServarrAction } from '@maintainerr/contracts';
import { ModuleRef } from '@nestjs/core';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Mocked, TestBed } from '@suites/unit';
import { Repository } from 'typeorm';
import { PlexApiService } from '../api/plex-api/plex-api.service';
import { SeerrApiService } from '../api/seerr-api/seerr-api.service';
import { ServarrService } from '../api/servarr-api/servarr.service';
import { TautulliApiService } from '../api/tautulli-api/tautulli-api.service';
import { Exclusion } from '../rules/entities/exclusion.entities';
import { RuleGroup } from '../rules/entities/rule-group.entities';
import { SettingsDataService } from '../settings/settings-data.service';
import { Collection } from './entities/collection.entities';
import { CollectionMedia } from './entities/collection_media.entities';
import { RemovalKeptError } from './removal-kept.error';
import { RemovalLimitService } from './removal-limit.service';
import { SafeRemovalService } from './safe-removal.service';

const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY);
const seconds = (date: Date) => Math.floor(date.getTime() / 1000);

/** Everything the checks read, for a movie nothing keeps. */
const removable = () => ({
  collection: {
    id: 5,
    type: 'movie',
    mediaServerType: MediaServerType.PLEX,
    arrAction: ServarrAction.DELETE,
    radarrSettingsId: 1,
    additionalArrSettingsIds: null as number[] | null,
    listExclusions: true,
  },
  radarrSetting: { id: 1, exclusionTag: 'save' } as unknown,
  member: {
    collectionId: 5,
    mediaServerId: '100',
    tmdbId: 700,
    addDate: daysAgo(70),
    isManual: false,
    includedByRule: true,
    manualMembershipSource: null,
    ruleEvaluationFailed: false,
  } as Record<string, unknown> | null,
  ruleGroup: { id: 9 } as { id: number } | null,
  exclusions: [] as { mediaServerId: string; ruleGroupId: number | null }[],
  plex: {
    ratingKey: '100',
    type: 'movie',
    title: 'Sample Movie: Part One',
    year: 2001,
    guid: 'plex://movie/abc123',
    Guid: [{ id: 'imdb://tt700' }, { id: 'tmdb://700' }],
    Media: [
      {
        Part: [
          { file: '/plex/Sample Movie (2001)/Sample Movie (2001).mkv' },
        ] as { file?: string }[],
      },
    ],
  } as Record<string, any> | undefined,
  sessions: [] as Record<string, unknown>[] | Error,
  movie: {
    id: 33,
    tmdbId: 700,
    tags: [4],
    movieFile: { path: '/radarr/Sample Movie (2001)/Sample Movie (2001).mkv' },
  } as Record<string, any> | null | undefined,
  tags: [
    { id: 3, label: 'save' },
    { id: 4, label: 'other' },
  ] as { id: number; label: string }[] | undefined,
  seerr: {
    id: 700,
    mediaInfo: { requests: [{ createdAt: daysAgo(400).toISOString() }] },
  } as Record<string, any> | undefined,
  plays: [
    play({ row_id: 1, rating_key: 555, guid: 'plex://movie/zzz', title: 'B' }),
  ] as ReturnType<typeof play>[] | Error,
  /** What the rules read; undefined answers from the plays above. */
  playsById: undefined as ReturnType<typeof play>[] | null | undefined,
  owner: { username: 'Owner' } as { username: string } | undefined,
  users: [
    { plexId: 11, username: 'owner', uuid: 'u1' },
    { plexId: 12, username: 'brother', uuid: 'u2' },
    { plexId: 13, username: 'cousin', uuid: 'u3' },
    // Left behind in Plex by someone who is no longer shared with.
    { plexId: 19, username: 'former guest', uuid: undefined },
  ] as { plexId: number; username: string; uuid?: string }[] | Error,
  shared: [{ $: { id: '12' } }, { $: { id: '13' } }] as
    { $: { id: string } }[] | Error,
  watchlists: { u1: [{ id: 'other' }], u2: [], u3: null } as Record<
    string,
    { id: string }[] | null | undefined
  >,
  rules: true as boolean | Error,
  ruleVersion: '9,1',
});

function play(overrides: Record<string, unknown> = {}) {
  const at = seconds(daysAgo(900));
  return {
    row_id: 2,
    rating_key: 100,
    guid: 'plex://movie/abc123',
    title: 'Sample Movie: Part One',
    year: 2001,
    user_id: 1,
    date: at,
    started: at,
    stopped: at + 60,
    ...overrides,
  };
}

const oldPlay = play;
const recentPlay = (overrides: Record<string, unknown> = {}) => {
  const at = seconds(daysAgo(100));
  return play({ date: at, started: at, stopped: at + 60, ...overrides });
};

describe('SafeRemovalService', () => {
  let service: SafeRemovalService;
  let state: ReturnType<typeof removable>;
  let limit: Mocked<RemovalLimitService>;
  let radarr: {
    getMovieByTmdbId: jest.Mock;
    getTags: jest.Mock;
    deleteMovieOnce: jest.Mock;
  };

  const answer = <T>(value: T | Error): Promise<T> =>
    value instanceof Error ? Promise.reject(value) : Promise.resolve(value);

  beforeEach(async () => {
    process.env.REMOVALS = 'on';
    process.env.REMOVAL_WATCHLIST_USERS = 'owner, Brother';
    state = removable();

    const { unit, unitRef } =
      await TestBed.solitary(SafeRemovalService).compile();
    service = unit;

    const repository = <T>(entity: new () => T) =>
      unitRef.get<Mocked<Repository<any>>>(
        getRepositoryToken(entity) as string,
      );
    repository(Collection).findOne.mockImplementation(
      async () => state.collection,
    );
    repository(CollectionMedia).findOne.mockImplementation(
      async () => state.member,
    );
    repository(CollectionMedia).find.mockImplementation(async () => [
      state.member,
    ]);
    repository(RuleGroup).findOne.mockImplementation(
      async () => state.ruleGroup,
    );
    repository(Exclusion).find.mockImplementation(async () => state.exclusions);

    unitRef
      .get(SettingsDataService)
      .getRadarrSetting.mockImplementation(
        async () => state.radarrSetting as any,
      );
    radarr = {
      getMovieByTmdbId: jest.fn(async () => state.movie),
      getTags: jest.fn(async () => state.tags),
      deleteMovieOnce: jest.fn(async () => {
        state.movie = null;
      }),
    };
    unitRef
      .get(ServarrService)
      .getRadarrApiClient.mockResolvedValue(radarr as any);

    const plexApi = unitRef.get(PlexApiService);
    plexApi.getMetadata.mockImplementation(async () => state.plex as any);
    plexApi.getActiveSessionsOrThrow.mockImplementation(() =>
      answer(state.sessions as any),
    );
    plexApi.getOwnerDataFromPlexTv.mockImplementation(
      async () => state.owner as any,
    );
    plexApi.getCorrectedUsers.mockImplementation(() =>
      answer(state.users as any),
    );
    plexApi.getAllUsersFromPlexTvOrThrow.mockImplementation(() =>
      answer(state.shared as any),
    );
    plexApi.getWatchlistIdsForUser.mockImplementation(
      async (uuid) => state.watchlists[uuid] as any,
    );

    const tautulliApi = unitRef.get(TautulliApiService);
    tautulliApi.getAllMoviePlays.mockImplementation(() =>
      answer(state.plays as any),
    );
    tautulliApi.getHistory.mockImplementation(async () =>
      state.playsById !== undefined
        ? (state.playsById as any)
        : (state.plays as any[]).filter(({ rating_key }) => rating_key === 100),
    );
    unitRef
      .get(SeerrApiService)
      .getMovie.mockImplementation(async () => state.seerr as any);
    unitRef.get(ModuleRef).get.mockReturnValue({
      stillMatches: jest.fn(() => answer(state.rules)),
      version: jest.fn(async () => state.ruleVersion),
    });
    limit = unitRef.get(RemovalLimitService);
  });

  afterEach(() => {
    delete process.env.REMOVALS;
    delete process.env.REMOVAL_WATCHLIST_USERS;
  });

  it('counts, then deletes through Radarr, a movie nothing keeps', async () => {
    await service.remove(5, '100');

    expect(radarr.deleteMovieOnce).toHaveBeenCalledTimes(1);
    expect(radarr.deleteMovieOnce).toHaveBeenCalledWith(33, true);
    expect(limit.take.mock.invocationCallOrder[0]).toBeLessThan(
      radarr.deleteMovieOnce.mock.invocationCallOrder[0],
    );
  });

  it('removes a movie last played before the look-back window', async () => {
    state.plays = [oldPlay(), oldPlay({ row_id: 3 })];
    state.playsById = [oldPlay({ group_count: 2 })];
    await service.remove(5, '100');
    expect(radarr.deleteMovieOnce).toHaveBeenCalledTimes(1);
  });

  const kept: [string, () => void][] = [
    ['removals are off', () => delete process.env.REMOVALS],
    ['removals are not exactly on', () => (process.env.REMOVALS = 'true')],
    [
      'the list does nothing',
      () => (state.collection.arrAction = ServarrAction.DO_NOTHING),
    ],
    [
      'the list deletes in another way',
      () =>
        (state.collection.arrAction = ServarrAction.UNMONITOR_DELETE_EXISTING),
    ],
    ['the list holds shows', () => (state.collection.type = 'show')],
    [
      'the list has a second Radarr',
      () => (state.collection.additionalArrSettingsIds = [2]),
    ],
    [
      'the list has no Radarr',
      () => (state.collection.radarrSettingsId = undefined),
    ],
    [
      'the Radarr setting is unreadable',
      () => (state.radarrSetting = { status: 'NOK' }),
    ],
    [
      'exclusions write another tag',
      () => (state.radarrSetting = { id: 1, exclusionTag: 'other' }),
    ],

    ['it left the list', () => (state.member = null)],
    [
      'it was added by hand',
      () => (state.member.manualMembershipSource = 'local'),
    ],
    [
      'the last rule run failed for it',
      () => (state.member.ruleEvaluationFailed = true),
    ],
    ['it joined on an unknown day', () => (state.member.addDate = 'x')],
    [
      'it is excluded everywhere',
      () => state.exclusions.push({ mediaServerId: '100', ruleGroupId: null }),
    ],
    [
      'it is excluded from this list',
      () => state.exclusions.push({ mediaServerId: '100', ruleGroupId: 9 }),
    ],
    ['the list has no rule group', () => (state.ruleGroup = null)],

    ['Plex does not answer', () => (state.plex = undefined)],
    ['Plex answers for another item', () => (state.plex.ratingKey = '101')],
    ['it is not a movie', () => (state.plex.type = 'show')],
    ['it is in the trash', () => (state.plex.deletedAt = 1)],
    ['it is unmatched', () => (state.plex.guid = 'local://100')],
    ['it has no TMDB id', () => (state.plex.Guid = [{ id: 'imdb://tt700' }])],
    ['it has two TMDB ids', () => state.plex.Guid.push({ id: 'tmdb://701' })],
    ['it has two versions', () => state.plex.Media.push(state.plex.Media[0])],
    [
      'it is in two parts',
      () => state.plex.Media[0].Part.push({ file: '/plex/b.mkv' }),
    ],

    ['the sessions are unreadable', () => (state.sessions = new Error('down'))],
    ['it is playing', () => (state.sessions = [{ ratingKey: '100' }])],
    [
      'it is playing from another library',
      () =>
        (state.sessions = [{ ratingKey: '7', guid: 'plex://movie/abc123' }]),
    ],

    ['Radarr does not answer', () => (state.movie = undefined)],
    ['Radarr does not know it', () => (state.movie = null)],
    ['Radarr answers another movie', () => (state.movie.tmdbId = 701)],
    ['the list means another movie', () => (state.member.tmdbId = 701)],
    ['Radarr has no file', () => delete state.movie.movieFile],
    [
      'Radarr has another file',
      () =>
        (state.movie.movieFile.path = '/radarr/Sample Movie (2001)/Other.mkv'),
    ],
    ['the tags are unreadable', () => (state.tags = undefined)],
    ['the protective tag is gone', () => (state.tags = [])],
    ['it has the protective tag', () => state.movie.tags.push(3)],
    [
      'the protective tag has no id',
      () => delete (state.tags as { id?: number }[])[0].id,
    ],
    ['its tags are missing', () => delete state.movie.tags],

    ['Seerr does not answer', () => (state.seerr = undefined)],
    ['Seerr answers another movie', () => (state.seerr.id = 701)],
    ['Seerr hides requests', () => delete state.seerr.mediaInfo.requests],
    [
      'a request has no date',
      () => (state.seerr.mediaInfo.requests = [{ createdAt: undefined }]),
    ],
    [
      'it was requested recently',
      () =>
        (state.seerr.mediaInfo.requests = [
          { createdAt: daysAgo(100).toISOString() },
        ]),
    ],

    ['the history is unreadable', () => (state.plays = new Error('down'))],
    ['it was played recently', () => (state.plays = [recentPlay()])],
    [
      'it was played since it joined the list, long ago',
      () => {
        state.member.addDate = daysAgo(1000);
        state.seerr.mediaInfo.requests = [];
        state.plays = [oldPlay()];
      },
    ],
    [
      'it was played under another Plex id',
      () => (state.plays = [oldPlay({ rating_key: 90 })]),
    ],
    [
      'it was played under a legacy guid',
      () =>
        (state.plays = [
          oldPlay({
            rating_key: 90,
            guid: 'com.plexapp.agents.imdb://tt700?lang=en',
            title: 'Renamed',
          }),
        ]),
    ],
    [
      'a play has its title, spelled differently, and a year next to its own',
      () =>
        (state.plays = [
          oldPlay({
            rating_key: 90,
            guid: 'x',
            title: 'SAMPLE MOVIE - Part One',
            year: 2002,
          }),
        ]),
    ],
    [
      'a play has its title and no year',
      () => (state.plays = [oldPlay({ rating_key: 90, guid: 'x', year: '' })]),
    ],
    [
      'the rules cannot read its plays',
      () => {
        state.plays = [oldPlay()];
        state.playsById = null;
      },
    ],
    [
      'the rules miss its plays',
      () => {
        state.plays = [oldPlay()];
        state.playsById = [];
      },
    ],
    [
      'the rules miss one of several plays',
      () => {
        state.plays = [oldPlay(), oldPlay({ row_id: 3 })];
        state.playsById = [oldPlay()];
      },
    ],
    [
      'the rules miss a viewer',
      () => {
        state.plays = [oldPlay(), oldPlay({ row_id: 3, user_id: 2 })];
        state.playsById = [oldPlay()];
      },
    ],

    ['the owner is unknown', () => (state.owner = undefined)],
    [
      'no Watchlists are required',
      () => delete process.env.REMOVAL_WATCHLIST_USERS,
    ],
    [
      'the owner is not required',
      () => (process.env.REMOVAL_WATCHLIST_USERS = 'brother,cousin'),
    ],
    [
      'one name is given twice',
      () => (process.env.REMOVAL_WATCHLIST_USERS = 'owner,Owner'),
    ],
    [
      'a required person is unknown to Plex',
      () => (process.env.REMOVAL_WATCHLIST_USERS = 'owner,brothr'),
    ],
    [
      'the shared accounts are unreadable',
      () => (state.shared = new Error('down')),
    ],
    [
      'a shared account is missing from the users',
      () => (state.shared as unknown[]).push({ $: { id: '14' } }),
    ],
    ['the users are unreadable', () => (state.users = new Error('down'))],
    [
      'an account has no Watchlist id',
      () => delete (state.users as { uuid?: string }[])[2].uuid,
    ],
    ['a required Watchlist is not shared', () => (state.watchlists.u2 = null)],
    [
      'a required Watchlist is unreadable',
      () => (state.watchlists.u1 = undefined),
    ],
    [
      'another Watchlist fails for now',
      () => (state.watchlists.u3 = undefined),
    ],
    [
      'it is on a required Watchlist',
      () => (state.watchlists.u2 = [{ id: 'abc123' }]),
    ],
    [
      'it is on another Watchlist',
      () => (state.watchlists.u3 = [{ id: 'abc123' }]),
    ],

    ['the rules no longer match', () => (state.rules = false)],
    ['the rules are unreadable', () => (state.rules = new Error('down'))],
  ];

  it.each(kept)('keeps the movie when %s', async (label, change) => {
    change();
    await expect(service.remove(5, '100')).rejects.toThrow(RemovalKeptError);
    expect(limit.take).not.toHaveBeenCalled();
    expect(radarr.deleteMovieOnce).not.toHaveBeenCalled();
  });

  it.each([
    ['assertRoom' as const, new RemovalKeptError('limit')],
    ['take' as const, new Error('disk full')],
  ])('keeps the movie when the count refuses (%s)', async (method, error) => {
    limit[method].mockRejectedValue(error);
    await expect(service.remove(5, '100')).rejects.toThrow(RemovalKeptError);
    expect(radarr.deleteMovieOnce).not.toHaveBeenCalled();
  });

  // The slow reads leave time for someone to press play or tag the movie.
  it.each([
    ['is played', () => (state.sessions = [{ ratingKey: '100' }])],
    ['meets new rules', () => (state.ruleVersion = '9,2')],
    ['is tagged', () => state.movie.tags.push(3)],
    [
      'is excluded',
      () => state.exclusions.push({ mediaServerId: '100', ruleGroupId: null }),
    ],
    [
      'is upgraded',
      () => {
        state.plex.Media[0].Part[0].file = '/plex/A/New.mkv';
        state.movie.movieFile.path = '/radarr/A/New.mkv';
      },
    ],
    [
      'loses its list action',
      () => (state.collection.arrAction = ServarrAction.DO_NOTHING),
    ],
  ])('keeps a movie that %s during the checks', async (label, change) => {
    const rules = (service as any).moduleRef.get();
    rules.stillMatches.mockImplementation(async () => {
      change();
      return true;
    });
    await expect(service.remove(5, '100')).rejects.toThrow(RemovalKeptError);
    expect(radarr.deleteMovieOnce).not.toHaveBeenCalled();
  });

  it('gives up on a check that never answers', async () => {
    jest.useFakeTimers();
    try {
      (service as any).moduleRef
        .get()
        .stillMatches.mockReturnValue(new Promise(() => {}));
      const outcome = service.remove(5, '100').catch((error) => error);
      await jest.advanceTimersByTimeAsync(180_000);
      expect(await outcome).toBeInstanceOf(RemovalKeptError);
      expect(radarr.deleteMovieOnce).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps a movie when the time runs out after the checks', async () => {
    jest.useFakeTimers();
    try {
      const { version } = (service as any).moduleRef.get();
      version
        .mockResolvedValueOnce(state.ruleVersion)
        .mockImplementationOnce(async () => {
          jest.advanceTimersByTime(180_000);
          return state.ruleVersion;
        });
      await expect(service.remove(5, '100')).rejects.toThrow(RemovalKeptError);
      expect(radarr.deleteMovieOnce).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([
    ['still has the movie', () => undefined],
    ['does not answer afterwards', () => (state.movie = undefined)],
  ])('fails when Radarr %s', async (label, change) => {
    radarr.deleteMovieOnce.mockImplementation(async () => {
      change();
      throw new Error('timeout');
    });
    const error = await service.remove(5, '100').catch((reason) => reason);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(RemovalKeptError);
    expect(limit.take).toHaveBeenCalledTimes(1);
    expect(radarr.deleteMovieOnce).toHaveBeenCalledTimes(1);
  });

  it('counts a delete that Radarr finished after the request gave up', async () => {
    radarr.deleteMovieOnce.mockImplementation(async () => {
      state.movie = null;
      throw new Error('timeout');
    });
    await expect(service.remove(5, '100')).resolves.toBeUndefined();
  });

  it('reports every reason with removals and the list turned off, and removes nothing', async () => {
    delete process.env.REMOVALS;
    state.collection.arrAction = ServarrAction.DO_NOTHING;
    state.sessions = [{ ratingKey: '100' }];
    state.plays = [recentPlay()];
    state.rules = false;

    const report = await service.report(5);

    expect(report.setup).toHaveLength(1);
    expect(report.members).toEqual([
      {
        mediaServerId: '100',
        title: 'Sample Movie: Part One',
        keep: [
          'it is playing',
          'it was played recently',
          'the rules of the list no longer match it',
        ],
      },
    ]);
    expect(limit.take).not.toHaveBeenCalled();
    expect(radarr.deleteMovieOnce).not.toHaveBeenCalled();
  });
});
