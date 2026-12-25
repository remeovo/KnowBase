import { afterEach, expect, it, vi } from 'vitest';
import { GitHubMarkdownClient } from './github-markdown-client';

const commit = '1'.repeat(40);
const tree = '2'.repeat(40);
const blob = '3'.repeat(40);
const file = {
  path: 'docs/travel.md',
  sha: blob,
  size: 20,
  type: 'blob',
  mode: '100644',
};
const signal = () => new AbortController().signal;

function fixture(...responses: object[]) {
  const fetch = vi
    .fn()
    .mockImplementation(async () => Response.json(responses.shift()));
  vi.stubGlobal('fetch', fetch);
  return { fetch, client: new GitHubMarkdownClient() };
}

afterEach(() => vi.unstubAllGlobals());

it('uses one commit tree, scopes regular Markdown files and downloads only verified blob IDs', async () => {
  const { client, fetch } = fixture(
    { private: false, default_branch: 'release/docs' },
    { sha: commit, commit: { tree: { sha: tree } } },
    {
      truncated: false,
      tree: [
        file,
        { ...file, path: 'private/ignore.md' },
        { ...file, path: 'docs/link.md', mode: '120000' },
      ],
    },
    {
      sha: blob,
      encoding: 'base64',
      content: Buffer.from('差旅上限 800 元').toString('base64'),
    },
  );
  const snapshot = await client.snapshot('owner/repo', 'docs', signal());
  expect(snapshot).toEqual({
    commit,
    files: [{ path: 'docs/travel.md', blob }],
  });
  expect(await client.markdown('owner/repo', blob, signal())).toBe(
    '差旅上限 800 元',
  );
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    'https://api.github.com/repos/owner/repo',
    'https://api.github.com/repos/owner/repo/commits/release%2Fdocs',
    `https://api.github.com/repos/owner/repo/git/trees/${tree}?recursive=1`,
    `https://api.github.com/repos/owner/repo/git/blobs/${blob}`,
  ]);
  expect(fetch.mock.calls.every(([, init]) => init.redirect === 'error')).toBe(
    true,
  );
});

it.each([
  { truncated: true, tree: [] },
  { truncated: false, tree: [file, file] },
  { truncated: false, tree: [{ ...file, size: 300000 }] },
  {
    truncated: false,
    tree: Array.from({ length: 21 }, (_, i) => ({
      ...file,
      path: `docs/${i}.md`,
    })),
  },
])(
  'rejects an incomplete, ambiguous or oversized snapshot',
  async (listing) => {
    const { client } = fixture(
      { private: false, default_branch: 'main' },
      { sha: commit, commit: { tree: { sha: tree } } },
      listing,
    );
    await expect(
      client.snapshot('owner/repo', 'docs', signal()),
    ).rejects.toMatchObject({ status: 502 });
  },
);

it('rejects a private repository before reading its tree and rejects mismatched blobs', async () => {
  const { client, fetch } = fixture(
    { private: true, default_branch: 'main' },
    { sha: commit, encoding: 'base64', content: 'YQ==' },
  );
  await expect(
    client.snapshot('owner/repo', '', signal()),
  ).rejects.toMatchObject({ status: 502 });
  expect(fetch).toHaveBeenCalledOnce();
  await expect(
    client.markdown('owner/repo', blob, signal()),
  ).rejects.toMatchObject({ status: 502 });
});
