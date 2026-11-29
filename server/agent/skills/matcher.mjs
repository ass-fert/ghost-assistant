/**
 * 技能匹配：话 → (技能, 槽位)。
 *
 * 只看触发词与排除词，不做模糊匹配：确定性意图要「要么命中、要么不命中」，
 * 否则会把「打开客厅灯」这类本应走设备控制的句子抢走。
 */

import { SKILLS } from './definitions.mjs';

const ROOMS = Object.freeze([
  { id: 'living_room', name: '客厅', words: ['客厅', '大厅', '起居室'] },
  { id: 'bedroom', name: '卧室', words: ['卧室', '房间', '床头'] },
  { id: 'study', name: '书房', words: ['书房', '工作间'] },
  { id: 'kitchen', name: '厨房', words: ['厨房'] },
]);

/** 从话里抽出房间槽位；没有就返回 null，由技能用默认房间。 */
export function extractRoom(utterance) {
  for (const room of ROOMS) {
    if (room.words.some((word) => utterance.includes(word))) return { id: room.id, name: room.name };
  }
  return null;
}

/**
 * @param {string} text
 * @returns {{ skill: object, slots: object }|null}
 */
export function matchSkill(text) {
  const utterance = String(text ?? '').trim();
  if (!utterance) return null;
  for (const skill of SKILLS) {
    if (skill.exclude?.some((pattern) => pattern.test(utterance))) continue;
    if (!skill.triggers.some((pattern) => pattern.test(utterance))) continue;
    const slots = {};
    if (skill.slots?.includes('room')) {
      const room = extractRoom(utterance);
      if (room) {
        slots.room = room.id;
        slots.roomName = room.name;
      }
    }
    return { skill, slots };
  }
  return null;
}

export default matchSkill;
