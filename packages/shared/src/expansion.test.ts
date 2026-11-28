import { expect, test } from 'vitest';
import { addUnit, applyIntent, attackOptions, createGame, maxHp, speed, units, type Game, type Side, type Unit } from './game';
import { battleIntents, developmentOptions } from './legal';
import { captureBoard, orientSpectatorView, spectatorView, viewFor } from './view';

const card = (number: number) => `fusion_${number}`;
const plague = 'base_5_plague';
const corpse = 'base_9_corpse';
const knight = 'base_6_knight';
const underworld = 'fusion_01_underworld_golem';

function onBoard(game: Game, side: Side, slot: number, id: string, star = 1): Unit {
  const unit = addUnit(game, side, id, star);
  game.players[side].bench.pop();
  game.players[side].field[slot] = unit;
  return unit;
}
function battle(): Game {
  return { ...createGame(), phase: 'battle', round: 1, attackRounds: [1, 1] };
}
const attack = (game: Game, side: Side, source: Unit, target?: Unit) =>
  applyIntent(game, side, { type: 'attack', id: source.id, target: target?.id });
const ability = (game: Game, side: Side, source: Unit, target?: Unit) =>
  applyIntent(game, side, { type: 'ability', id: source.id, target: target?.id });
const fieldCard = (game: Game, side: Side, slot: number) => game.players[side].field[slot]!;
const choose = (game: Game, value: number) =>
  applyIntent(game, game.pending!.side, { type: 'choose', value });

test('终末启示录可以合成和更换，双方视角可见，群攻无法命中 a 位', () => {
  let game = createGame();
  game.players[0].lp = 3;
  const ids = ['base_4_apostle', corpse, corpse, corpse].map(id => addUnit(game, 0, id).id);
  game = applyIntent(game, 0, { type: 'fuse', card: card(23), ids });
  const first = game.players[0].bench[0];
  expect(developmentOptions(game, 0)).toContainEqual({ type: 'place', slot: -1, id: first.id });
  expect(() => applyIntent(game, 0, { type: 'place', slot: 2, id: first.id })).toThrow();
  game = applyIntent(game, 0, { type: 'place', slot: -1, id: first.id });
  const replacement = addUnit(game, 0, card(23));
  game = applyIntent(game, 0, { type: 'place', slot: -1, id: replacement.id });
  expect(game.players[0].bench.map(unit => unit.id)).toEqual([first.id]);
  expect(orientSpectatorView(spectatorView(game, []), 1).opponent.aSlot?.id).toBe(replacement.id);
  expect(viewFor(game, 1, captureBoard(game)).opponent.aSlot?.id).toBe(replacement.id);
  game = applyIntent(game, 0, { type: 'bench', id: replacement.id });
  expect(game.players[0].aSlot).toBeNull();
  game = applyIntent(game, 0, { type: 'place', slot: -1, id: replacement.id });
  const aoe = onBoard(game, 0, 2, 'fusion_08_bug_queen');
  const enemy = onBoard(game, 1, 2, underworld);
  game.players[1].aSlot = structuredClone(game.players[0].aSlot);
  game.players[1].aSlot!.id = 900;
  expect(speed(game.players[0])).toBeGreaterThan(0);
  expect(attackOptions(game, 0, aoe).targets).toEqual([enemy]);
  expect(attackOptions(game, 0, aoe).targets.some(unit => unit.id === 900)).toBe(false);
});

test('场地魔法降低双方普通防御至零下限', () => {
  const game = battle();
  const ally = onBoard(game, 0, 2, card(28));
  const enemy = onBoard(game, 1, 2, underworld);
  enemy.defense = 3;
  onBoard(game, 1, 0, knight);
  const alpha = addUnit(game, 0, card(23));
  const baseline = attack(game, 0, ally, enemy);
  game.players[0].aSlot = alpha;
  game.players[0].bench.pop();
  const next = attack(game, 0, ally, enemy);
  expect(fieldCard(next, 1, 2).hp).toBe(enemy.hp - 10);
  expect(fieldCard(baseline, 1, 2).hp).toBeGreaterThan(fieldCard(next, 1, 2).hp);
  const foe = onBoard(next, 1, 1, card(22));
  const defender = onBoard(next, 0, 0, underworld, 2);
  defender.defense = 2;
  expect(fieldCard(attack(next, 1, foe, defender), 0, 0).hp).toBe(defender.hp - 15);
});

test('救国圣女退场，护佑挡敌方主动伤害但普通攻击仍可扣血', () => {
  const game = battle();
  const saint = onBoard(game, 0, 0, card(20));
  const ally = onBoard(game, 0, 2, card(22));
  const medic = onBoard(game, 1, 2, plague);
  const knightEnemy = onBoard(game, 1, 1, knight);
  expect(battleIntents(game, 0)).toContainEqual({ type: 'ability', id: saint.id, target: ally.id, ally: undefined });
  const next = ability(game, 0, saint, ally);
  expect(next.players[0].field[0]).toBeNull();
  expect(fieldCard(next, 0, 2).warded).toBe(true);
  expect(fieldCard(ability(next, 1, medic, ally), 0, 2).hp).toBe(ally.hp);
  expect(fieldCard(attack(next, 1, knightEnemy, ally), 0, 2).hp).toBeLessThan(ally.hp);
});

test('庭院之魔女先打 12 真伤，再对 4 HP 的幸存目标追加 4 真伤，下一次攻击升到 14 真伤', () => {
  const game = battle();
  const witch = onBoard(game, 0, 2, card(21));
  const enemy = onBoard(game, 1, 2, underworld);
  enemy.hp = 16;
  onBoard(game, 1, 3, underworld, 2);
  const next = attack(game, 0, witch, enemy);
  expect(next.log.filter(entry => entry.kind === 'damage').map(entry => entry.amount)).toEqual([12, 4]);
  expect(next.players[1].field[2]).toBeNull();
  expect(attackOptions(next, 0, fieldCard(next, 0, 2)).trueDamage).toBe(14);
});

test.each([false, true])('生命之魔女赠予当前和上限，返场时处理原位被占（%s）', occupied => {
  const game = battle();
  const witch = onBoard(game, 0, 0, card(22));
  const ally = onBoard(game, 0, 2, corpse);
  onBoard(game, 0, 4, card(28));
  const enemy = onBoard(game, 1, 2, card(26));
  ally.hp = 1;
  witch.hp = 15;
  const gifted = ability(game, 0, witch, ally);
  expect(fieldCard(gifted, 0, 2).hp).toBe(13);
  expect(maxHp(fieldCard(gifted, 0, 2))).toBe(14);
  if (occupied) onBoard(gifted, 0, 0, knight);
  const next = attack(gifted, 1, enemy, ally);
  if (occupied) {
    expect(fieldCard(next, 0, 0).card).toBe(knight);
    expect(next.players[0].bench.some(unit => unit.id === witch.id)).toBe(true);
  } else {
    expect(fieldCard(next, 0, 0)).toMatchObject({ id: witch.id, hp: 10, gifted: true });
    expect(battleIntents(next, 0).some(intent => intent.type === 'ability' && intent.id === witch.id)).toBe(false);
  }
});

test('二星亡灵魔术师转化高融、普通友军和自身，临时亡者不会循环转化', () => {
  const game = battle();
  game.active = 1;
  const mage = onBoard(game, 0, 0, card(24), 2);
  const high = onBoard(game, 0, 1, card(22));
  const ally = onBoard(game, 0, 2, knight);
  const attacker = onBoard(game, 1, 2, card(21));
  high.hp = ally.hp = mage.hp = 1;
  let next = attack(game, 1, attacker, high);
  expect(fieldCard(next, 0, 1)).toMatchObject({ card: 'fusion_17_corpse', star: 1, temporary: true });
  next.active = 1;
  next = attack(next, 1, attacker, ally);
  const temporary = fieldCard(next, 0, 2);
  expect(temporary).toMatchObject({ card: corpse, star: 2, temporary: true });
  next.active = 1;
  next = attack(next, 1, attacker, temporary);
  expect(next.players[0].field[2]).toBeNull();
  next.active = 1;
  next = attack(next, 1, attacker, mage);
  expect(fieldCard(next, 0, 0)).toMatchObject({ card: corpse, star: 3, temporary: true });
  const after = applyIntent(next, 1, { type: 'surrender', battle: 1 });
  expect(units(after.players[0]).some(unit => unit.temporary)).toBe(false);
});

test('远古支配者免费锁定，本小轮只能一次，目标下小轮仍有必发技', () => {
  const game = battle();
  const ruler = onBoard(game, 0, 2, card(25));
  const enemy = onBoard(game, 1, 2, card(27));
  const locked = ability(game, 0, ruler, enemy);
  expect(locked.active).toBe(0);
  expect(fieldCard(locked, 0, 2).acted).toBe(false);
  expect(() => ability(locked, 0, ruler, enemy)).toThrow('只能发动一次');
  expect(locked.players[1].field[2]).toMatchObject({ attackLocked: true, nonMandatoryLocked: true });
  const next = attack(locked, 0, ruler, enemy);
  expect(next.pending).toBeUndefined();
  expect(fieldCard(next, 0, 2).hp).toBeCloseTo(ruler.hp - 6.8);
  expect(battleIntents(next, 1)).toContainEqual({ type: 'skip', id: enemy.id });
  const after = applyIntent(next, 1, { type: 'skip', id: enemy.id });
  expect(fieldCard(after, 1, 2).attackLocked).toBe(false);
  expect(fieldCard(after, 0, 2).lockUsed).toBe(false);
});

test('星空之魔女只强化其他友军，退场引爆星光', () => {
  const game = battle();
  const witch = onBoard(game, 0, 2, card(26));
  const ally = onBoard(game, 0, 3, underworld);
  const enemy = onBoard(game, 1, 2, card(22));
  onBoard(game, 1, 1, underworld);
  expect(attackOptions(game, 0, witch).trueDamage).toBe(15);
  witch.hp = 1;
  const marked = attack(game, 0, witch, enemy);
  const resisted = attack(marked, 1, enemy, ally);
  expect(fieldCard(resisted, 0, 3).hp).toBe(3);
  const next = attack(marked, 1, enemy, witch);
  expect(fieldCard(next, 1, 2).hp).toBe(4);
  expect(fieldCard(next, 0, 3).hp).toBe(ally.hp);
  expect(next.log.some(entry => entry.unit === enemy.id && entry.amount === 1)).toBe(true);
});

test('天启龙按实际扣血反伤，疫医技能和致命伤均可触发', () => {
  const game = battle();
  const source = onBoard(game, 0, 2, plague);
  const spare = onBoard(game, 0, 0, underworld);
  const dragon = onBoard(game, 1, 2, card(27));
  onBoard(game, 1, 0, underworld);
  const pending = ability(game, 0, source, dragon);
  const reflected = choose(pending, 0);
  const lost = dragon.hp - fieldCard(reflected, 1, 2).hp;
  expect(lost).toBeGreaterThan(0);
  expect(fieldCard(reflected, 0, 0).hp).toBeCloseTo(spare.hp - lost * 0.4);
  dragon.hp = 1;
  const lethal = ability(game, 0, source, dragon);
  expect(lethal.pending).toBeUndefined();
  expect(fieldCard(lethal, 0, 0).hp).toBeCloseTo(spare.hp - 0.4);
});

test('巨像分担伤害时向下取整，自己忽略防御', () => {
  const game = battle();
  const foe = onBoard(game, 0, 2, card(25));
  const target = onBoard(game, 1, 2, card(22));
  const guardian = onBoard(game, 1, 3, card(28));
  guardian.defense = 99;
  const next = attack(game, 0, foe, target);
  expect(fieldCard(next, 1, 2).hp).toBe(target.hp - 9);
  expect(fieldCard(next, 1, 3).hp).toBe(guardian.hp - 8);
  const direct = attack(game, 0, foe, guardian);
  expect(fieldCard(direct, 1, 3).hp).toBe(guardian.hp - 17);
});

test('庭达罗斯之犬复制被击破目标的星级和初始 HP 比例，结束后恢复原卡', () => {
  const game = battle();
  const hound = onBoard(game, 0, 2, card(29), 2);
  const victim = onBoard(game, 1, 2, corpse, 3);
  onBoard(game, 1, 0, underworld);
  victim.hp = 1;
  victim.bonusHp = 20;
  const next = choose(attack(game, 0, hound, victim), 1);
  expect(fieldCard(next, 0, 2)).toMatchObject({ id: hound.id, card: corpse, star: 3, hp: 1 });
  const after = applyIntent(next, 1, { type: 'surrender', battle: 1 });
  expect(fieldCard(after, 0, 2)).toMatchObject({ id: hound.id, card: card(29), star: 2 });
});

test('血肉支配者击破双方从者均加当前与上限，成长不超过 35', () => {
  const game = battle();
  const flesh = onBoard(game, 0, 2, card(30), 2);
  const victim = onBoard(game, 1, 2, corpse);
  onBoard(game, 1, 1, card(21));
  const ally = onBoard(game, 0, 3, corpse);
  flesh.bonusHp = 13;
  flesh.hp = 30;
  const first = attack(game, 0, flesh, victim);
  expect(fieldCard(first, 0, 2).hp).toBe(32);
  expect(maxHp(fieldCard(first, 0, 2))).toBe(35);
  const next = attack(first, 1, fieldCard(first, 1, 1), ally);
  expect(fieldCard(next, 0, 2).hp).toBe(32);
  expect(maxHp(fieldCard(next, 0, 2))).toBe(35);
});

test('凋灵之魔女选择命中减益，退场对敌方施加持续减益', () => {
  const game = battle();
  const wither = onBoard(game, 0, 2, card(31));
  onBoard(game, 0, 4, underworld);
  const enemy = onBoard(game, 1, 2, card(22));
  wither.hp = 1;
  const hit = choose(attack(game, 0, wither, enemy), 1);
  expect(fieldCard(hit, 1, 2).defensePenalty).toBe(1);
  const next = attack(hit, 1, enemy, wither);
  expect(fieldCard(next, 1, 2)).toMatchObject({ defensePenalty: 1, attackPenalty: 4, defenseFactor: 0.7 });
});

test('母舰到临者开局免费封主动技，敌方首个小轮结束即恢复', () => {
  const game = createGame();
  const ship = onBoard(game, 0, 2, card(32));
  onBoard(game, 0, 0, card(28), 2);
  const target = onBoard(game, 1, 2, underworld);
  const medic = onBoard(game, 1, 1, plague);
  const ready = applyIntent(applyIntent(game, 0, { type: 'ready' }), 1, { type: 'ready' });
  expect(ready.pending?.label).toContain('母舰');
  const opening = choose(ready, 1);
  expect(fieldCard(opening, 0, 2).acted).toBe(false);
  expect(fieldCard(opening, 1, 2).activeLocked).toBe(true);
  const next = attack(opening, 0, ship, target);
  expect(next.log.find(entry => entry.kind === 'damage' && entry.unit === target.id)?.amount).toBe(15);
  expect(battleIntents(next, 1).some(intent => intent.type === 'ability' && intent.id === medic.id)).toBe(false);
  const normal = battleIntents(next, 1).find(intent => intent.type === 'attack' || intent.type === 'skip')!;
  const after = applyIntent(next, 1, normal);
  expect(fieldCard(after, 1, 1).activeLocked).toBeFalsy();
});
