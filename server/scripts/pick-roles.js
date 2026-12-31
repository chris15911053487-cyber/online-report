/** 看板模板安装脚本共用：选可见角色 */
const { loadAppRoles } = require('../src/roles');

/**
 * 只接受系统里已有的角色；不写 = 名称为「管理层」的角色。
 * @param {string} wantedText 逗号分隔的角色标识
 * @param {{ what?: string, flag?: string }} [text] 提示里的叫法与命令行参数名
 */
async function pickRoles(pool, wantedText, { what = '', flag = 'roles' } = {}) {
  const all = await loadAppRoles(pool);
  const text = all.map((r) => `${r.roleKey}（${r.label}）`).join('、');
  const wanted = String(wantedText || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  const unknown = wanted.filter((k) => !all.some((r) => r.roleKey === k));
  if (unknown.length) throw new Error(`没有这些角色：${unknown.join('、')}；现有角色：${text}`);
  const roles = wanted.length ? wanted : all.filter((r) => r.label.trim() === '管理层').map((r) => r.roleKey);
  console.log(roles.length ? `${what}可见角色：管理员、${roles.join('、')}` : `没有名称为「管理层」的角色，装好后${what}只有管理员能看。现有角色：${text}\n请先在「角色定义」里新增管理层角色，再用 --${flag}=角色标识 安装。`);
  return roles;
}

module.exports = { pickRoles };
