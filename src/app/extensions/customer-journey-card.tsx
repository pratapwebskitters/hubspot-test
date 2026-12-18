import { hubspot } from "@hubspot/ui-extensions";
import { Journey } from "./Journey";

hubspot.extend<"crm.record.tab">(({ context }) => (
  <Journey objectTypeId={context.crm.objectTypeId} />
));
