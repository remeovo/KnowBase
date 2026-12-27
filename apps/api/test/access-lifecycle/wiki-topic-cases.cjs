const assert = require('node:assert/strict');
const { eventually } = require('./environment.cjs');
const {
  upload,
  publish,
  remove,
  findSource,
  readCitation,
} = require('./fixtures.cjs');

function register(ctx) {
  ctx.scenario(
    'wiki-onboarding-topic-reviews-two-current-sources',
    async () => {
      const { admin, owner, reader } = ctx.actors;
      const pageTitle = '新人入职';
      const handbook = await publish(
        ctx,
        await upload(ctx, {
          token: 'OnboardingHandbook',
          text: 'OnboardingHandbook 报到时携带身份证。',
        }),
      );
      let accounts = await publish(
        ctx,
        await upload(ctx, {
          token: 'OnboardingAccounts',
          text: 'OnboardingAccounts 由直属经理发起开户申请。',
        }),
      );
      const firstCitation = await findSource(
        owner,
        handbook,
        'OnboardingHandbook',
      );
      const secondCitation = await findSource(
        owner,
        accounts,
        'OnboardingAccounts',
      );
      const input = {
        title: pageTitle,
        sections: [
          {
            heading: '报到材料',
            text: '报到时携带身份证。',
            citations: [firstCitation],
          },
          {
            heading: '开通账号',
            text: '由直属经理发起开户申请。',
            citations: [secondCitation],
          },
        ],
      };
      await owner(
        'POST',
        '/wiki/pages',
        { ...input, sections: [{ ...input.sections[0], citations: [] }] },
        400,
      );
      const { id, status } = await owner('POST', '/wiki/pages', input, 201);
      assert.equal(status, 'draft');
      const route = `/wiki/pages/${id}`;
      await reader('GET', route, undefined, 404);
      const draft = await admin('GET', route + '?view=draft');
      assert.deepEqual(draft.inputSources, []);
      for (const [section, expected] of input.sections.entries()) {
        const [citation] = draft.sections[section].citations;
        assert.deepEqual(citation, expected.citations[0]);
        assert.ok(
          JSON.stringify(await readCitation(admin, citation)).includes(
            expected.text,
          ),
        );
      }
      await owner(
        'POST',
        route + '/publish',
        { stateVersion: draft.stateVersion },
        403,
      );
      await admin(
        'POST',
        route + '/publish',
        { stateVersion: draft.stateVersion },
        201,
      );
      const live = await reader('GET', route);
      assert.equal(live.status, 'published');
      assert.equal(live.title, pageTitle);
      assert.deepEqual(
        live.sections.map(({ citations }) => citations),
        [[firstCitation], [secondCitation]],
      );

      const createDependency = async (
        title,
        citations,
        inputSources,
        published = true,
      ) => {
        const page = await owner(
          'POST',
          '/wiki/pages',
          {
            title,
            sections: [{ ...input.sections[0], citations }],
          },
          201,
        );
        if (inputSources.length) {
          await ctx.env.source.query(
            'UPDATE kh_wiki_revision SET input_sources = $2::jsonb WHERE page_id = $1',
            [page.id, JSON.stringify(inputSources)],
          );
        }
        if (published) {
          const pageRoute = `/wiki/pages/${page.id}`;
          const { stateVersion } = await admin(
            'GET',
            pageRoute + '?view=draft',
          );
          await admin('POST', pageRoute + '/publish', { stateVersion }, 201);
        }
        return page.id;
      };
      const generated = await createDependency(
        '保留生成来源',
        [firstCitation],
        [secondCitation],
      );
      await createDependency('只在草稿引用', [secondCitation], [], false);
      const hidden = await createDependency(
        '失效资料的页面',
        [secondCitation],
        [firstCitation],
      );
      await ctx.env.source.query(
        'UPDATE kh_wiki_revision SET input_sources = $2::jsonb WHERE page_id = $1',
        [
          hidden,
          JSON.stringify([
            {
              ...firstCitation,
              reference: {
                ...firstCitation.reference,
                generation: secondCitation.reference.generation,
              },
            },
          ]),
        ],
      );
      await admin('GET', `/wiki/pages/${hidden}`, undefined, 404);
      const releasePath = `/documents/${accounts.id}/release`;
      const release = await owner('PUT', releasePath, {
        baseVersion: accounts.version,
        markdown: 'OnboardingAccounts 由新人提交开户申请。',
      });
      const impactPath = `${releasePath}/impact?contentId=${release.contentId}`;
      await admin('GET', impactPath, undefined, 409);
      await owner(
        'POST',
        `${releasePath}/submit`,
        { contentId: release.contentId },
        204,
      );
      await owner('GET', impactPath, undefined, 403);
      await admin(
        'GET',
        `${releasePath}/impact?contentId=invalid`,
        undefined,
        400,
      );
      await admin(
        'GET',
        `${releasePath}/impact?contentId=${secondCitation.reference.contentId}`,
        undefined,
        409,
      );
      const impact = await admin('GET', impactPath);
      assert.deepEqual(
        impact.pages.map(({ id, title, revision, hasDraft }) => ({
          id,
          title,
          revision,
          hasDraft,
        })),
        [
          { id, title: pageTitle, revision: 1, hasDraft: false },
          {
            id: generated,
            title: '保留生成来源',
            revision: 1,
            hasDraft: false,
          },
        ].sort((a, b) => a.id.localeCompare(b.id)),
      );
      assert.equal(impact.baseVersion, accounts.version);
      assert.equal(impact.version, release.version);
      assert.equal(impact.next, null);
      const { revision, stateVersion } = impact.pages.find(
        (page) => page.id === generated,
      );
      const selected = { pageId: generated, revision, stateVersion };
      const approval = {
        contentId: release.contentId,
        approved: true,
        wikiDrafts: [selected],
      };
      await admin(
        'POST',
        `${releasePath}/review`,
        { ...approval, wikiDrafts: [selected, selected] },
        400,
      );
      await admin(
        'POST',
        `${releasePath}/review`,
        {
          ...approval,
          wikiDrafts: [{ ...selected, stateVersion: stateVersion + 1 }],
        },
        409,
      );
      const draftEvents = () =>
        ctx.env.source.query(
          `SELECT body::jsonb AS body FROM kh_pipeline_outbox WHERE routing_key='wiki.release.draft' AND body::jsonb->>'contentId'=$1`,
          [release.contentId],
        );
      assert.deepEqual(await draftEvents(), []);
      await reader('GET', route);
      await ctx.env.arm(
        'wiki-release-activation',
        'activate.kg.before',
        'pause',
        { documentId: accounts.id },
      );
      await admin('POST', `${releasePath}/review`, approval, 204);
      await ctx.env.paused('wiki-release-activation');
      try {
        assert.deepEqual(await draftEvents(), []);
        await reader('GET', route);
        await admin(
          'GET',
          `/wiki/pages/${generated}?view=draft`,
          undefined,
          404,
        );
      } finally {
        await ctx.env.release('wiki-release-activation');
      }
      await ctx.env.published(accounts.id, release.version);
      await eventually(
        async () => {
          const [page] = await ctx.env.source.query(
            'SELECT draft_revision FROM kh_wiki_page WHERE id=$1',
            [generated],
          );
          return page.draft_revision === 2;
        },
        'selected Wiki draft',
        25000,
      );
      assert.deepEqual(
        (await draftEvents()).map(({ body }) => body.selection),
        [selected],
      );
      const updated = await admin('GET', `/wiki/pages/${generated}?view=draft`);
      assert.deepEqual(
        updated.inputSources.map(({ documentId, reference }) => [
          documentId,
          reference.contentId,
        ]),
        [
          [handbook.id, firstCitation.reference.contentId],
          [accounts.id, release.contentId],
        ],
      );
      assert.ok(
        updated.sections.some((section) =>
          section.text.includes('由新人提交开户申请'),
        ),
      );
      await admin('GET', `${route}?view=draft`, undefined, 404);
      accounts = await owner('GET', `/documents/${accounts.id}`);
      await admin('GET', impactPath, undefined, 409);
      await reader('GET', route, undefined, 404);
      const reviews = await admin('GET', '/wiki/source-reviews');
      const review = reviews.items.find((item) => item.pageId === id);
      assert.ok(review?.reasons.includes('revision_changed'));
      assert.ok(!JSON.stringify(review).includes(pageTitle));
      await owner('POST', '/wiki/pages', input, 404);
      const drafts = await owner('GET', '/wiki/pages?status=draft');
      assert.deepEqual(
        drafts.items.map(({ id, revision }) => ({ id, revision })),
        [{ id: generated, revision: 2 }],
      );

      const replacement = await findSource(
        owner,
        accounts,
        'OnboardingAccounts',
      );
      const current = await owner(
        'POST',
        '/wiki/pages',
        {
          ...input,
          sections: [
            input.sections[0],
            {
              heading: '开通账号',
              text: '由新人提交开户申请。',
              citations: [replacement],
            },
          ],
        },
        201,
      );
      const currentRoute = `/wiki/pages/${current.id}`;
      const freshDraft = await admin('GET', currentRoute + '?view=draft');
      await admin(
        'POST',
        currentRoute + '/publish',
        { stateVersion: freshDraft.stateVersion },
        201,
      );
      assert.equal(
        (await reader('GET', currentRoute)).sections[1].text,
        '由新人提交开户申请。',
      );

      await ctx.env.source.query(
        `UPDATE kh_document SET permissions = '{"visibility":"PRIVATE","userIds":[],"teams":[]}'::jsonb WHERE id=$1`,
        [accounts.id],
      );
      await reader('GET', currentRoute, undefined, 404);
      await owner('GET', currentRoute);
      const catalog = await reader('GET', '/wiki/pages');
      assert.ok(
        catalog.items.every((item) => ![id, current.id].includes(item.id)),
      );
      await remove(ctx, handbook);
      await remove(ctx, accounts);
      return {
        citedDocuments: 2,
        draftRequiresApproval: true,
        staleSourceOpensReview: true,
        revokedSourceHidesPage: true,
      };
    },
  );
}

module.exports = { register };
