import { useMemo, type ReactNode } from 'react';
import {
  WikiCitationLinks,
  WikiRevisionSources,
} from '@/components/wiki-revision-content';
import type { WikiRevision } from '@/lib/api';
import {
  alignWikiSections,
  wikiCitationsChanged,
  wikiTextDiff,
  type WikiTextRun,
} from '@/lib/wiki-version-diff';

const beforeHighlight =
  'rounded-sm bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200';
const afterHighlight =
  'rounded-sm bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200';

function Highlight({
  runs,
  side,
}: {
  runs: WikiTextRun[];
  side: 'before' | 'after';
}) {
  return runs.map(({ text, changed }, index) => {
    if (!changed) return text;
    return side === 'before' ? (
      <del key={index} className={beforeHighlight}>
        {text}
      </del>
    ) : (
      <ins key={index} className={`${afterHighlight} no-underline`}>
        {text}
      </ins>
    );
  });
}

function DiffPair({ before, after }: { before: ReactNode; after: ReactNode }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-px bg-border sm:grid-cols-2">
      <div className="min-w-0 space-y-2 bg-card p-3 sm:p-4">{before}</div>
      <div className="min-w-0 space-y-2 bg-card p-3 sm:p-4">{after}</div>
    </div>
  );
}

function RevisionLabel({
  revision,
  position,
}: {
  revision: number;
  position?: number;
}) {
  return (
    <p className="text-xs font-medium text-muted-foreground">
      第 {revision} 版{position === undefined ? '' : ` · 第 ${position} 节`}
    </p>
  );
}

type Row = ReturnType<typeof alignWikiSections>[number];

function SectionDiff({
  row,
  before,
  after,
}: {
  row: Row;
  before: number;
  after: number;
}) {
  const { previous, current, moved, textChanged, sourcesChanged } = row;
  const heading = wikiTextDiff(
    previous?.content.heading ?? '',
    current?.content.heading ?? '',
  );
  const body = wikiTextDiff(
    previous?.content.text ?? '',
    current?.content.text ?? '',
  );
  const badges = [
    ...(!previous ? ['新增小节'] : []),
    ...(!current ? ['删除小节'] : []),
    ...(moved ? ['顺序变化'] : []),
    ...(textChanged ? ['文字修改'] : []),
    ...(sourcesChanged ? ['引用变化'] : []),
  ];
  return (
    <section
      className="overflow-hidden rounded-md border border-border"
      aria-label={current?.content.heading ?? previous?.content.heading}
    >
      <header className="flex flex-wrap gap-2 border-b border-border bg-muted/35 px-3 py-2 text-xs">
        {badges.length ? (
          badges.map((badge) => (
            <span
              key={badge}
              className="rounded border border-border bg-background px-1.5 py-0.5 font-medium"
            >
              {badge}
            </span>
          ))
        ) : (
          <span className="text-muted-foreground">未变更</span>
        )}
      </header>
      <DiffPair
        before={
          <>
            <RevisionLabel revision={before} position={previous?.position} />
            {previous ? (
              <>
                <h5 className="break-words text-sm font-semibold">
                  <Highlight runs={heading.left} side="before" />
                </h5>
                <p className="whitespace-pre-wrap break-words text-sm leading-6">
                  <Highlight runs={body.left} side="before" />
                </p>
                <WikiCitationLinks citations={previous.content.citations} />
              </>
            ) : (
              <p className="text-sm text-muted-foreground">此版本没有该小节</p>
            )}
          </>
        }
        after={
          <>
            <RevisionLabel revision={after} position={current?.position} />
            {current ? (
              <>
                <h5 className="break-words text-sm font-semibold">
                  <Highlight runs={heading.right} side="after" />
                </h5>
                <p className="whitespace-pre-wrap break-words text-sm leading-6">
                  <Highlight runs={body.right} side="after" />
                </p>
                <WikiCitationLinks citations={current.content.citations} />
              </>
            ) : (
              <p className="text-sm text-muted-foreground">此版本没有该小节</p>
            )}
          </>
        }
      />
    </section>
  );
}

export function WikiVersionDiffView({
  before,
  after,
}: {
  before: WikiRevision;
  after: WikiRevision;
}) {
  const rows = useMemo(
    () => alignWikiSections(before.sections, after.sections),
    [before.sections, after.sections],
  );
  const title = wikiTextDiff(before.title, after.title);
  const retainedChanged = wikiCitationsChanged(
    before.inputSources,
    after.inputSources,
  );
  return (
    <article className="space-y-3" aria-label="小节差异">
      <p className="text-xs text-muted-foreground">
        按右侧版本顺序对齐同一小节；左侧划线为原文，右侧底色为变更。
      </p>
      <div className="overflow-hidden rounded-md border border-border">
        <DiffPair
          before={
            <>
              <RevisionLabel revision={before.revision} />
              <h4 className="break-words font-semibold">
                <Highlight runs={title.left} side="before" />
              </h4>
            </>
          }
          after={
            <>
              <RevisionLabel revision={after.revision} />
              <h4 className="break-words font-semibold">
                <Highlight runs={title.right} side="after" />
              </h4>
            </>
          }
        />
      </div>
      {rows.map((row) => (
        <SectionDiff
          key={row.id}
          row={row}
          before={before.revision}
          after={after.revision}
        />
      ))}
      {(before.inputSources.length > 0 || after.inputSources.length > 0) && (
        <div className="overflow-hidden rounded-md border border-border">
          <p className="border-b border-border bg-muted/35 px-3 py-2 text-xs font-medium">
            {retainedChanged ? '保留来源有变化' : '保留来源未变化'}
          </p>
          <DiffPair
            before={
              <>
                <RevisionLabel revision={before.revision} />
                <WikiRevisionSources sources={before.inputSources} />
              </>
            }
            after={
              <>
                <RevisionLabel revision={after.revision} />
                <WikiRevisionSources sources={after.inputSources} />
              </>
            }
          />
        </div>
      )}
    </article>
  );
}
