import { expect, it } from 'vitest';
import { graphProseInput } from './graph-prose-input';

it('retains original prose and inline identifiers but excludes fenced examples', () => {
  const source =
    '# Heading\n\n`Source` calls Sink.\n\n```sh\nignored command\n```\n\nSink stores records.';
  const actual = graphProseInput(source);
  expect(actual).toContain('`Source` calls Sink.');
  expect(actual).toContain('Sink stores records.');
  expect(actual).not.toContain('ignored command');
});

it('skips heading-only fenced code chunks and preserves original prose without a fence', () => {
  expect(graphProseInput('# Heading\n\n~~~sh\ncode only\n~~~')).toBe('');
  expect(graphProseInput(' plain text \n')).toBe(' plain text \n');
});

it('keeps prose and tables after an adjacent fence without inventing content', () => {
  const table = '| Service | Role |\n| --- | --- |\n| Relay | Transit |';
  const actual = graphProseInput(`~~~sh\nexample\n~~~\n${table}`);
  expect(actual).toBe(table);
});
