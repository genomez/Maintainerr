import { externalLinks } from './externalLinks';

describe('externalLinks', () => {
  it('answers nothing when neither address is set', () => {
    expect(externalLinks({})).toEqual({});
  });

  it.each([
    ['https://plex.example.com', 'https://plex.example.com'],
    [' https://plex.example.com// ', 'https://plex.example.com'],
    ['http://media.example.com/plex/', 'http://media.example.com/plex'],
    ['https://name:secret@plex.example.com/?a=1#b', 'https://plex.example.com'],
  ])('reads %s', (value, expected) => {
    expect(externalLinks({ PLEX_BROWSER_URL: value }).plexUrl).toBe(expected);
    expect(externalLinks({ TAUTULLI_BROWSER_URL: value }).tautulliUrl).toBe(
      expected,
    );
  });

  it.each(['', '  ', 'plex.example.com', 'javascript:alert(1)', 'https://'])(
    'ignores %j',
    (value) => {
      expect(externalLinks({ PLEX_BROWSER_URL: value }).plexUrl).toBe(
        undefined,
      );
    },
  );
});
