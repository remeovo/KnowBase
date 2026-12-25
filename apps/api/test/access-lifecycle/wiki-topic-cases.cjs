const assert = require('node:assert/strict');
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

      await owner('PUT', `/documents/${accounts.id}/content`, {
        markdown: 'OnboardingAccounts 由新人提交开户申请。',
      });
      accounts = await publish(ctx, accounts);
      await reader('GET', route, undefined, 404);
      const reviews = await admin('GET', '/wiki/source-reviews');
      const review = reviews.items.find((item) => item.pageId === id);
      assert.ok(review?.reasons.includes('revision_changed'));
      assert.ok(!JSON.stringify(review).includes(pageTitle));
      await owner('POST', '/wiki/pages', input, 404);
      const drafts = await owner('GET', '/wiki/pages?status=draft');
      assert.deepEqual(drafts.items, []);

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
