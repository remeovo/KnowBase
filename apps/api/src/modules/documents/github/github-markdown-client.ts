import {
  BadGatewayException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';

const MAX_TREE_BYTES = 10 * 1024 * 1024;
const MAX_FILE_BYTES = 256 * 1024;
export const MAX_GITHUB_MARKDOWN_FILES = 20;
const sha = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{40}$/.test(value);

export interface GitHubMarkdownFile {
  path: string;
  blob: string;
}
interface GitHubTreeEntry {
  path?: string;
  mode?: string;
  type?: string;
  sha?: string;
  size?: number;
}

@Injectable()
export class GitHubMarkdownClient {
  async snapshot(repository: string, directory: string, signal: AbortSignal) {
    const base = `/repos/${repository}`;
    const repo = await this.json<{
      private?: boolean;
      default_branch?: string;
    }>(base, 1024 * 1024, signal);
    if (
      repo.private !== false ||
      typeof repo.default_branch !== 'string' ||
      !repo.default_branch
    )
      throw this.invalid();
    const head = await this.json<{
      sha?: string;
      commit?: { tree?: { sha?: string } };
    }>(
      `${base}/commits/${encodeURIComponent(repo.default_branch)}`,
      2 * 1024 * 1024,
      signal,
    );
    if (!sha(head.sha) || !sha(head.commit?.tree?.sha)) throw this.invalid();
    const listing = await this.json<{
      truncated?: boolean;
      tree?: GitHubTreeEntry[];
    }>(
      `${base}/git/trees/${head.commit.tree.sha}?recursive=1`,
      MAX_TREE_BYTES,
      signal,
    );
    if (listing.truncated !== false || !Array.isArray(listing.tree))
      throw this.invalid();
    const files: GitHubMarkdownFile[] = [];
    const paths = new Set<string>();
    for (const entry of listing.tree) {
      if (!entry || typeof entry.path !== 'string') throw this.invalid();
      if (
        (directory && !entry.path.startsWith(`${directory}/`)) ||
        entry.type !== 'blob' ||
        !/\.md$/i.test(entry.path)
      )
        continue;
      // Git symlinks are stored as blobs too. They are outside this connector's source set.
      if (entry.mode === '120000') continue;
      if (
        !['100644', '100755'].includes(entry.mode ?? '') ||
        !sha(entry.sha) ||
        !Number.isSafeInteger(entry.size) ||
        entry.size! < 0 ||
        entry.size! > MAX_FILE_BYTES ||
        paths.has(entry.path)
      )
        throw this.invalid();
      paths.add(entry.path);
      files.push({ path: entry.path, blob: entry.sha });
      if (files.length > MAX_GITHUB_MARKDOWN_FILES) throw this.invalid();
    }
    return { commit: head.sha, files };
  }

  async markdown(repository: string, blob: string, signal: AbortSignal) {
    const data = await this.json<{
      sha?: string;
      encoding?: string;
      content?: string;
    }>(`/repos/${repository}/git/blobs/${blob}`, MAX_FILE_BYTES * 2, signal);
    if (
      data.sha !== blob ||
      data.encoding !== 'base64' ||
      typeof data.content !== 'string'
    )
      throw this.invalid();
    const encoded = data.content.replace(/\s/g, '');
    if (encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded))
      throw this.invalid();
    const bytes = Buffer.from(encoded, 'base64');
    if (bytes.length > MAX_FILE_BYTES) throw this.invalid();
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      if (!text.trim() || text.includes('\u0000')) throw this.invalid();
      return text;
    } catch {
      throw this.invalid();
    }
  }

  private async json<T>(
    path: string,
    limit: number,
    signal: AbortSignal,
  ): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`https://api.github.com${path}`, {
        redirect: 'error',
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'KnowBase-Markdown-Sync',
        },
        signal,
      });
    } catch {
      throw new ServiceUnavailableException(
        'GitHub is temporarily unavailable',
      );
    }
    if (
      response.status === 429 ||
      (response.status === 403 &&
        response.headers.get('x-ratelimit-remaining') === '0')
    ) {
      await response.body?.cancel().catch(() => undefined);
      throw new ServiceUnavailableException('GitHub rate limit reached');
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => undefined);
      throw this.invalid();
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      for (;;) {
        const result = await reader.read();
        if (result.done) break;
        bytes += result.value.byteLength;
        if (bytes > limit) throw this.invalid();
        chunks.push(result.value);
      }
      const data: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (!data || typeof data !== 'object' || Array.isArray(data))
        throw this.invalid();
      return data as T;
    } catch {
      throw this.invalid();
    } finally {
      await reader.cancel().catch(() => undefined);
    }
  }

  private invalid() {
    return new BadGatewayException(
      'GitHub returned an unavailable or unsupported Markdown snapshot',
    );
  }
}
