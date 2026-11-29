/**
 * 本地意图判定：决定一句话交给「内置 AstrBot」还是「幽灵本地 Agent」。
 *
 * AstrBot 不持有本机设备能力，所以设备控制、场景、传感器查询必须留在本地，
 * 由 Agent 的工具/规则完成；其余开放对话交给 AstrBot。
 */
import { findDeviceId } from '../devices/index.mjs';

const LOCAL_PATTERNS = [
  /晚安|睡觉|睡眠/,
  /回家|离家|出门/,
  /观影|看电影/,
  /温度|几度|室温|湿度|空气/,
  /场景/,
];

export function isLocalIntent(text) {
  const utterance = String(text ?? '').trim();
  if (!utterance) return false;
  if (findDeviceId(utterance)) return true;
  return LOCAL_PATTERNS.some((pattern) => pattern.test(utterance));
}

export default isLocalIntent;
