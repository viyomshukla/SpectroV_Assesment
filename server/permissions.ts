import type { Permission, Role, User } from "../shared/types.ts";
import type { Db } from "./db.ts";

const GRANTS: Record<Role, Permission[]> = {
  viewer: ["payments.read", "products.read"],
  support: ["payments.read", "payments.flag", "payments.refund", "products.read", "reports.create"],
  manager: [
    "payments.read", "payments.flag", "payments.retry", "payments.refund",
    "products.read", "reports.create", "reports.export", "audit.readAll",
  ],
};

/** Largest refund each role may issue, in paise. */
const REFUND_LIMIT: Record<Role, number> = { viewer: 0, support: 500000, manager: Infinity };

export const can = (user: User, permission: Permission) => GRANTS[user.role].includes(permission);
export const permissionsOf = (user: User) => GRANTS[user.role];
export const refundLimit = (user: User) => REFUND_LIMIT[user.role];

export function getUser(db: Db, id: string): User | undefined {
  return db.prepare("SELECT * FROM users WHERE id=?").get(id) as User | undefined;
}
