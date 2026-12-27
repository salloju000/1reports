/** The ready-made roles, as the server names them (HubRole). One per person. */
export type RoleKey = "administrator" | "user-manager" | "auditor" | "user";
/** What a role may do in the administration area (AdminAccess): see it, manage people, or everything. */
export type Permission = "view" | "people" | "administer";

export const roles: readonly { key: RoleKey; name: string; does: string }[] = [
  { key: "user", name: "User", does: "Uses their department's reports only." },
  { key: "user-manager", name: "User manager", does: "Manages users and departments, and can sign people out. Can't change report setup." },
  { key: "auditor", name: "Auditor", does: "Can look at the administration pages, but not change anything." },
  { key: "administrator", name: "Administrator", does: "Opens every report and manages the whole workspace." },
];
export const roleName = (key: string) => roles.find(role => role.key === key)?.name ?? "User";

export type Rights = {
  view: boolean; people: boolean; administer: boolean;
  /** Whether they may change accounts with this role: only an administrator may touch one with an administration role. */
  manages: (role: RoleKey) => boolean;
};

/**
 * What someone may do, so that the screens offer nothing else. The server checks every request itself; this only
 * decides what is shown. An administrator without a list (the demo) may do everything.
 */
export function rightsOf(account?: { administrator: boolean; permissions?: readonly Permission[] }): Rights {
  const may = (permission: Permission) => account?.permissions?.includes(permission) ?? !!account?.administrator;
  const people = may("people"), administer = may("administer");
  return { view: may("view"), people, administer, manages: role => administer || (people && role === "user") };
}
