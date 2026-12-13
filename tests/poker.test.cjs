const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function trainer(search = '?classic=1') {
  const html = fs.readFileSync(path.join(__dirname, '../public/poker/index.html'), 'utf8');
  const source = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const elements = {};
  const element = (id) =>
    (elements[id] ||= {
      innerHTML: '',
      textContent: '',
      value: 'all',
      checked: true,
      style: {},
      dataset: {},
      classList: {
        add() {},
        remove() {},
        toggle() {},
        contains() {
          return true;
        },
      },
      scrollIntoView() {},
      focus() {},
    });
  const context = {
    console,
    Math,
    JSON,
    Set,
    Object,
    Array,
    Number,
    String,
    localStorage: {
      getItem() {
        return null;
      },
      setItem() {},
    },
    document: {
      getElementById: element,
      querySelectorAll() {
        return [];
      },
      addEventListener() {},
      activeElement: { tagName: 'BODY' },
    },
    window: {},
    confirm() {
      return true;
    },
    location: { search, reload() {} },
  };
  vm.createContext(context);
  vm.runInContext(source, context);
  return { api: context.window.Trainer, context, elements };
}

test('all designed poker families keep valid cards, pots, answer choices, and draw prices', () => {
  const { api } = trainer();
  assert.equal(api.families.length, 165);
  assert.equal(new Set(api.families.map((f) => f.id)).size, 165);
  for (const family of api.families) {
    for (let repeat = 0; repeat < 100; repeat++) {
      const s = api.build(family);
      assert.equal(
        new Set([...s.hand, ...s.board]).size,
        s.hand.length + s.board.length,
        family.id,
      );
      assert.equal(s.board.length, { pre: 0, flop: 3, turn: 4, river: 5 }[s.stage]);
      assert.ok(s.call >= 0 && s.pot > 0, family.id);
      assert.ok(api.positions(s.n).includes(s.hero));
      assert.ok(
        api.options(s).some((option) => option.key === s.answer),
        family.id,
      );
      if (s.cat !== undefined)
        assert.equal(api.evaluate([...s.hand, ...s.board])[0], s.cat, family.id);
      if (s.stage === 'pre') {
        const contributions = { SB: 0.5, BB: 1 };
        for (const action of s.events)
          if (action.amount !== undefined) contributions[action.pos] = action.amount;
        assert.equal(
          Object.values(contributions).reduce((a, b) => a + b, 0),
          s.pot,
          family.id,
        );
        assert.equal(contributions[s.hero] || 0, s.own);
      } else {
        const contributed = s.events
          .filter((e) => e.round === s.stage && e.amount !== undefined)
          .reduce((sum, e) => sum + e.amount, 0);
        assert.equal(s.potBefore + contributed, s.pot, family.id);
        if (s.outs) {
          const chance =
            s.cardsToCome === 2
              ? 1 - ((47 - s.outs) / 47) * ((46 - s.outs) / 46)
              : s.outs / (s.stage === 'flop' ? 47 : 46);
          const price = s.call / (s.pot + s.call);
          assert.equal(s.answer, chance > price + 0.01 ? 'call' : 'fold', family.id);
        }
      }
    }
  }
});

test('all 169 starting classes are classified and suited overlaps use the stronger group', () => {
  const { api } = trainer();
  const ranks = '23456789TJQKA';
  let count = 0;
  for (let high = 0; high < 13; high++)
    for (let low = 0; low <= high; low++) {
      for (const suffix of high === low ? [''] : ['s', 'o']) {
        assert.match(api.tier(api.handFrom(ranks[high] + ranks[low] + suffix)), /^[ABCD]$/);
        count++;
      }
    }
  assert.equal(count, 169);
  assert.equal(api.tier(api.handFrom('AJs')), 'B');
  assert.equal(api.tier(api.handFrom('AJo')), 'C');
  assert.equal(api.tier(api.handFrom('54s')), 'D');
  assert.equal(api.late('CO', 4), false);
  assert.equal(api.late('BTN', 4), true);
});

test('hands described as unbeatable beat every possible current opponent holding', () => {
  const { api } = trainer();
  const deck = [...'23456789TJQKA'].flatMap((rank) => [...'shdc'].map((suit) => rank + suit));
  for (const id of [
    'full-flop',
    'quads-turn',
    'quads-flop',
    'quads-river',
    'royal-river',
    'royal-flop',
    'sf-flop',
    'sf-turn',
    'flush-flop',
    'straight-flop',
    'straight-turn',
    'board-quads-ace',
  ]) {
    const s = api.build(
      api.families.find((f) => f.id === id),
      false,
    );
    const known = [...s.hand, ...s.board];
    const hand = api.evaluate(known);
    const remaining = deck.filter((card) => !known.includes(card));
    for (let a = 0; a < remaining.length; a++)
      for (let b = a + 1; b < remaining.length; b++) {
        assert.ok(api.cmp(hand, api.evaluate([...s.board, remaining[a], remaining[b]])) >= 0, id);
      }
  }
});

test('every lesson explains both outcomes and cannot double-count an answer', () => {
  const { api, context } = trainer();
  for (const family of api.families) {
    context.fixtureID = family.id;
    vm.runInContext(
      `{
      state.current = build(families.find(f => f.id === fixtureID));
      state.answered = false;
      render();
      const before = stats.total;
      answer(state.current.answer);
      if (stats.total !== before + 1) throw Error('missing score');
      if (!document.getElementById('feedback').innerHTML.includes(state.current.rule)) throw Error('missing explanation');
      answer(state.current.answer);
      if (stats.total !== before + 1) throw Error('double score');
      state.answered = false;
      answer(state.current.answer === 'fold' ? 'call' : 'fold');
      if (!document.getElementById('feedback').innerHTML.includes('A useful one')) throw Error('missing incorrect explanation');
    }`,
      context,
    );
  }
});

test('stage filters and rotation draw each eligible lesson once before repeating', () => {
  const { context } = trainer();
  vm.runInContext(
    `{
    for (const stage of ['pre', 'flop', 'turn', 'river']) {
      for (const focus of ['all', 'position', 'pressure', 'made', 'draw', 'danger']) {
        state.stage = stage;
        state.focus = focus;
        state.stageBag = [];
        state.bags = {};
        const candidates = eligible();
        if (!candidates.length) {
          if (pickFamily() !== null) throw Error('empty filter returned a case');
          continue;
        }
        const seen = new Set();
        for (let i = 0; i < candidates.length; i++) {
          const next = pickFamily();
          if (!next || next.stage !== stage) throw Error('stage filter lost a case');
          if (focus !== 'all' && next.tag !== focus) throw Error('topic filter mismatch');
          if (seen.has(next.id)) throw Error('lesson repeated before rotation completed');
          seen.add(next.id);
        }
        if (!pickFamily()) throw Error('rotation failed to refill');
      }
    }
    state.stage = 'mix';
    state.focus = 'all';
    state.stageBag = [];
    state.bags = {};
    for (let round = 0; round < 40; round++) {
      const stages = new Set();
      for (let i = 0; i < 4; i++) {
        const next = pickFamily();
        if (!next) throw Error('mixed practice lost a case');
        stages.add(next.stage);
      }
      if (stages.size !== 4) throw Error('mixed practice did not balance stages');
    }
    state.stage = 'mix';
    state.focus = 'missed';
    state.stageBag = [];
    state.bags = {};
    stats.missed = ['quads-turn', 'full-flop'];
    const first = pickFamily();
    if (!first) throw Error('review was empty');
    stats.missed = stats.missed.filter(id => id !== first.id);
    const second = pickFamily();
    if (!second || second.id === first.id) throw Error('review repeated a cleared mistake');
    stats.missed = [];
    if (pickFamily() !== null) throw Error('empty review returned a case');
  }`,
    context,
  );
});

test('good pair against two checked opponents accepts the PDF check and the optional half-pot bet', () => {
  const { api, context } = trainer();
  const family = api.families.find((f) => f.id === 'multiway-value');
  for (let repeat = 0; repeat < 30; repeat++) {
    const s = api.build(family);
    assert.equal(s.answer, 'check');
    assert.equal(s.multi, true);
    assert.equal(s.call, 0);
    assert.equal(s.size, 6);
    assert.equal(s.pot, 12);
    assert.ok(s.acceptedAnswers.includes('bet'));
    assert.match(api.options(s).find((o) => o.key === 'bet').label, /0[.,]60|6 BB/);
  }
  for (const action of ['check', 'bet', 'fold', 'allin']) {
    context.practiceAction = action;
    vm.runInContext(
      `{
      state.current = build(families.find(f => f.id === 'multiway-value'));
      state.answered = false;
      render();
      const beforeCorrect = stats.correct;
      answer(practiceAction);
      const accepted = ['check', 'bet'].includes(practiceAction);
      if (stats.correct !== beforeCorrect + Number(accepted)) throw Error('incorrect guide-choice grading');
      const feedback = document.getElementById('feedback').innerHTML;
      if (!feedback.includes('Guide default: Check')) throw Error('missing PDF default');
      if (accepted && feedback.includes('A useful one to practise')) throw Error('valid guide choice marked wrong');
      if (practiceAction === 'bet' && !feedback.includes('Reasonable adjustment')) throw Error('adjustment not distinguished');
      if (!feedback.includes('Both choices are accepted')) throw Error('missing alternative explanation');
      if (alternatives(state.current).includes('without a stated reason')) throw Error('misleading bet explanation');
    }`,
      context,
    );
  }
});

test('decision guide boundaries and shared cards survive suit changes', () => {
  const { api } = trainer();
  const expected = {
    'defend-C-BTN2': 'call',
    'defend-C-CO2.5': 'call',
    'defend-C-BTN3': 'fold',
    'defend-C-UTG2': 'fold',
    'large-open-AKs10': 'raise',
    'large-open-AKs12': 'fold',
    'cold-reraise': 'fold',
    'raised-after-open-QQAK12': 'call',
    'shared-eights': 'fold',
    'shared-queens': 'bet',
    'pair-limit-flop18': 'call',
    'pair-limit-flop19': 'fold',
    'pair-limit-turn12': 'call',
    'pair-limit-turn13': 'fold',
    'pair-allin-8': 'call',
    'pair-allin-9': 'fold',
    'strong-raise-42': 'call',
    'strong-raise-44': 'fold',
    'pair-draw-allin': 'call',
    'shared-royal': 'call',
    'river-no-value': 'check',
    'set-raise': 'call',
  };
  for (const [id, action] of Object.entries(expected)) {
    const s = api.build(api.families.find((f) => f.id === id));
    assert.equal(s.answer, action, id);
    if (id === 'shared-eights') assert.equal(api.guideGroup(s), 'Weak');
    if (id === 'shared-queens') {
      assert.equal(api.guideGroup(s), 'Good pair');
      assert.equal(s.size, s.pot / 2);
    }
    if (id === 'shared-royal') assert.equal(api.guideGroup(s), 'Shared hand');
    if (id.startsWith('pair-limit')) assert.equal(api.guideGroup(s), 'Good pair');
  }
});

test('draw feedback explains overlaps, chance, price and the corresponding PDF pages', () => {
  const { context } = trainer();
  for (const [id, count, chance, price] of [
    ['draw-gap-flush', '9 flush + 4 straight − 1 overlap = 12', '26.1%', '20.0%'],
    ['draw-combo', '9 flush + 8 straight − 2 overlaps = 15', '32.6%', '25.0%'],
    ['pair-draw-allin', '13 of one suit − 4 visible = 9', '35.0%', '33.3%'],
  ]) {
    context.fixtureID = id;
    const html = vm.runInContext('explanation(build(families.find(f => f.id === fixtureID)))', context);
    for (const part of [count, chance, price, 'pdf#page=6', 'pdf#page=7'])
      assert.ok(html.includes(part), part);
  }
});

test('Chen + Simple is the default and offers a legal single answer for every lesson', () => {
  const { api, context } = trainer('');
  for (const f of api.families) {
    const s = api.build(f);
    assert.ok(api.options(s).some(a => a.key === s.answer), f.id);
    assert.equal(s.acceptedAnswers, undefined);
    assert.match(context.explanation(s), /chen-simple.pdf#page=/);
    if (s.answer === 'bet') assert.ok([0.5, 0.75].includes(s.size / s.pot));
    if (s.outs) assert.ok(['call', 'fold'].includes(s.answer));
  }
  assert.equal(context.chen(api.handFrom('AJs')), 10);
  assert.equal(context.chen(api.handFrom('AJo')), 8);
  assert.equal(context.chen(api.handFrom('22')), 5);
  assert.equal(api.build(api.families.find(f => f.id === 'cold-reraise')).answer, 'call');
});
