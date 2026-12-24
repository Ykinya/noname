/** 账号资料的公共约定，服务器和浏览器都用 */

/** 这台设备上的设置属于哪个账号 */
export const ACCOUNT_FLAG = "noname_account";
/** 还没送到服务器的改动 */
export const PENDING = "noname_account_pending";

/** 只对这台设备有意义，或由起始页管理的设置：不跟着账号走 */
const LOCAL_ONLY = /^(tmp_|reconnect_info$|last_ip$|recentIP$|mode$|directstartmode$|extensions$|phonelayout$|touchscreen$|totouched$|ui_zoom$|version$|asset_version$|prompt_|cardtempname_|db_|server_)/;
export const isAccountKey = (key: unknown): key is string => typeof key === "string" && key.length > 0 && key.length <= 120 && !LOCAL_ONLY.test(key);
