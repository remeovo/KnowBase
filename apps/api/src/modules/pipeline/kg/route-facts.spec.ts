import { expect, it } from 'vitest';
import { routeFacts } from './route-facts';

const line = 'Route: [ops.atlas|AtlasDesk] -forwards-to-> [ops.relay|RelayHub]';

it('retains verbatim evidence with directed IDs and normalized local aliases', () => {
  expect(routeFacts(`${line}\n${line}`)).toEqual([
    {
      fromId: 'ops.atlas',
      fromAlias: 'atlasdesk',
      toId: 'ops.relay',
      toAlias: 'relayhub',
      kind: 'forwards-to',
      quote: line,
    },
  ]);
});

it.each([
  `\`\`\`text\n${line}\n\`\`\``,
  `~~~\n${line}\n~~~`,
  `    ${line}`,
  `> Example\n${line}`,
  `<!--\n\n${line}\n\n-->`,
  `<pre>\n\n${line}\n\n</pre>`,
  `Example only:\n${line}`,
])(
  'rejects declarations inside examples or non-declaration blocks: %s',
  (source) => {
    expect(routeFacts(source)).toEqual([]);
  },
);

it('still accepts a separate declaration paragraph next to a fenced example', () => {
  const example = line.replaceAll('RelayHub', 'SampleHub');
  const source = `# Runbook\n\nReviewed operation.\n\n~~~text\n${example}\n~~~\n\n${line}`;
  expect(routeFacts(source).map((fact) => fact.quote)).toEqual([line]);
});

it('keeps an explicit original quote but refuses conflicting annotations on one declaration', () => {
  const first = `${line}\nRoute-Support: AtlasDesk   sends work to RelayHub.`;
  const second = `${line}\nRoute-Support: RelayHub receives new requests from AtlasDesk.`;
  expect(routeFacts(first)).toEqual([
    expect.objectContaining({
      supportQuote: 'AtlasDesk sends work to RelayHub.',
    }),
  ]);
  expect(routeFacts(`${first}\n\n${second}\n\n${first}`)).toEqual([]);
  expect(routeFacts(`${line}\n\n${first}`)).toEqual([]);
});

it.each([
  'AtlasDesk 转发到 RelayHub',
  'Route: [ops.atlas|AtlasDesk] -unknown-> [ops.relay|RelayHub]',
  'Route: [ops.atlas|AtlasDesk] -forwards-to-> [billing.relay|RelayHub]',
  'Route: [ops.atlas|AtlasDesk] -forwards-to-> [ops.atlas|DifferentAlias]',
])('does not infer a governed route from %s', (text) => {
  expect(routeFacts(text)).toEqual([]);
});
