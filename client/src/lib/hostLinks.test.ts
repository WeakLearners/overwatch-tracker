import { test } from 'node:test';
import assert from 'node:assert/strict';
import { peerUrl, readThemeParam, themeFromAddress, withTheme } from './hostLinks';

const base = 'https://mini.example.ts.net:3001';

test('only dark and light are read from a link', () => {
  assert.equal(readThemeParam('?theme=dark'), 'dark');
  assert.equal(readThemeParam('?x=1&theme=light'), 'light');
  assert.equal(readThemeParam('?theme=purple'), null);
  assert.equal(readThemeParam(''), null);
});

test('a link theme wins over the stored theme and leaves the address', () => {
  assert.deepEqual(themeFromAddress(`${base}/?theme=dark`, 'light'), { theme: 'dark', cleanUrl: `${base}/` });
  assert.deepEqual(themeFromAddress(`${base}/?theme=light`, 'dark'), { theme: 'light', cleanUrl: `${base}/` });
});

test('the other parts of the address stay', () => {
  assert.deepEqual(
    themeFromAddress(`${base}/trends?x=1&theme=dark&y=2#top`, null),
    { theme: 'dark', cleanUrl: `${base}/trends?x=1&y=2#top` },
  );
});

test('with no link theme the stored theme stays and the address is not changed', () => {
  assert.deepEqual(themeFromAddress(`${base}/`, 'dark'), { theme: 'dark', cleanUrl: null });
  assert.deepEqual(themeFromAddress(`${base}/?x=1`, 'light'), { theme: 'light', cleanUrl: null });
});

test('a wrong link value keeps the stored theme and the address', () => {
  assert.deepEqual(themeFromAddress(`${base}/?theme=purple`, 'dark'), { theme: 'dark', cleanUrl: null });
  assert.deepEqual(themeFromAddress(`${base}/?theme=`, 'light'), { theme: 'light', cleanUrl: null });
});

test('with no stored theme and no link theme the theme is light', () => {
  assert.deepEqual(themeFromAddress(`${base}/`, null), { theme: 'light', cleanUrl: null });
  assert.deepEqual(themeFromAddress(`${base}/`, 'purple'), { theme: 'light', cleanUrl: null });
});

const page = { protocol: 'https:', hostname: 'mini.example.ts.net' };

test('with no env address the lab is on port 3003 of the host that the page uses', () => {
  assert.equal(peerUrl(3003, undefined, page), 'https://mini.example.ts.net:3003/');
  assert.equal(peerUrl(3003, '   ', page), 'https://mini.example.ts.net:3003/');
});

test('an env address wins and ends in one slash', () => {
  assert.equal(peerUrl(3003, ' http://lab.example:4000// ', page), 'http://lab.example:4000/');
});

test('the lab address carries the current theme', () => {
  assert.equal(withTheme('http://a.example:3003/', 'dark'), 'http://a.example:3003/?theme=dark');
  assert.equal(withTheme('http://a.example:3003/?theme=dark', 'light'), 'http://a.example:3003/?theme=light');
});
