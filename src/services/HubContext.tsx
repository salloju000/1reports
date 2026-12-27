import { createContext, useContext, type ReactNode } from "react";
import type { CatalogMetadata } from "../types";
import type { ReportRepository } from "./contracts";
import { repository } from "./emptyRepository";
import type { PreferencesPersistence } from "./preferences";
import { preferencesPersistence } from "./storage";
import { rightsOf, type Permission, type Rights } from "./roles";

/** Who is signed in, as far as the pages need to know: to explain an empty list, or leave out what they may not do. */
export type Audience = {
  administrator: boolean; department: string | null;
  permissions?: readonly Permission[];
  /** They may browse, but an administrator has stopped them running reports. */
  restricted?: boolean;
};

const HubContext = createContext<{
  repository: ReportRepository;
  metadata?: CatalogMetadata;
  persistence: PreferencesPersistence;
  pendingFavorites?: ReadonlySet<string>;
  audience?: Audience;
}>({ repository, persistence: preferencesPersistence });
export function HubProvider({
  children,
  repository,
  metadata,
  persistence,
  pendingFavorites,
  audience,
}: {
  children: ReactNode;
  repository: ReportRepository;
  metadata?: CatalogMetadata;
  persistence: PreferencesPersistence;
  pendingFavorites?: ReadonlySet<string>;
  audience?: Audience;
}) {
  return (
    <HubContext.Provider value={{ repository, metadata, persistence, pendingFavorites, audience }}>
      {children}
    </HubContext.Provider>
  );
}
export const useHub = () => useContext(HubContext);
/** What the signed-in person may do in the administration area. */
export const useRights = (): Rights => rightsOf(useHub().audience);
