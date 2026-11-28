/**
 * 局域网后台公共入口。
 * 实现拆分在 admin/ 下：http（基础件）、auth（鉴权/CSRF）、live2d（模型目录）、
 * routes/*（按资源的路由）；startAdmin 只负责装配与请求流程。
 */
export { startAdmin, default } from './admin/index.mjs';
