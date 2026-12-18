import {
  Button,
  Divider,
  Flex,
  Heading,
  Text,
  LoadingSpinner,
  Tag,
} from "@hubspot/ui-extensions";
import {
  useRecordAssociationsCurrent,
  useRecordPropertiesCurrent,
} from "@hubspot/ui-extensions/crm";

const fields = [
  "suite_last_interaction_type",
  "suite_quote_estimate",
  "suite_registered_events",
  "suite_next_booking_datetime",
  "suite_booking_service",
  "suite_unlocked_assets",
];
const associatedFields = ["firstname", "lastname", "email", ...fields];
type Properties = Record<string, string | null>;
const titles: Record<string, string> = {
  quote: "Quote",
  event: "Event",
  booking: "Booking",
  gated_content: "Resource access",
};
const list = (raw: string | null) => [
  ...new Set(
    (raw || "")
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean),
  ),
];
function time(raw: string | null) {
  if (!raw) return "No booking recorded";
  const date = new Date(/^\d+$/.test(raw) ? Number(raw) : raw);
  if (!Number.isFinite(date.valueOf())) return raw;
  return date.toISOString().slice(0, 16).replace("T", " ") + " UTC";
}
function Activity({ p }: { p: Properties }) {
  const quote = p.suite_quote_estimate;
  const last = p.suite_last_interaction_type;
  const events = list(p.suite_registered_events);
  const assets = list(p.suite_unlocked_assets);
  return (
    <Flex direction="column" gap="xs">
      <Flex align="center" gap="sm">
        <Text>Last interaction</Text>
        <Tag>{last ? titles[last] || last : "None recorded"}</Tag>
      </Flex>
      <Text>
        <Text format={{ fontWeight: "bold" }}>Quote estimate</Text>{" "}
        {quote
          ? Number.isFinite(Number(quote))
            ? "USD " + Number(quote).toFixed(2)
            : quote
          : "No quote recorded"}
      </Text>
      <Text>
        <Text format={{ fontWeight: "bold" }}>Events</Text>{" "}
        {events.length
          ? events.map((e) => "#" + e).join(", ")
          : "No registrations"}
      </Text>
      <Text>
        <Text format={{ fontWeight: "bold" }}>Booking</Text>{" "}
        {[p.suite_booking_service, time(p.suite_next_booking_datetime)]
          .filter(Boolean)
          .join(" · ")}
      </Text>
      <Text>
        <Text format={{ fontWeight: "bold" }}>Unlocked resources</Text>{" "}
        {assets.length ? assets.join(", ") : "None unlocked"}
      </Text>
    </Flex>
  );
}
function Retry({ refresh }: { refresh: () => Promise<void> }) {
  return (
    <Flex direction="column">
      <Text>Could not load contact activity.</Text>
      <Button onClick={() => void refresh()}>Try again</Button>
    </Flex>
  );
}
function Contact() {
  const { properties, isLoading, error, refetch, isRefetching } =
    useRecordPropertiesCurrent({ properties: fields });
  if (isLoading) return <LoadingSpinner label="Loading contact" />;
  if (error) return <Retry refresh={refetch} />;
  return (
    <Flex direction="column" gap="sm">
      <Activity p={properties} />
      <Button
        variant="secondary"
        disabled={isRefetching}
        onClick={() => void refetch()}
      >
        Refresh
      </Button>
    </Flex>
  );
}
function Deal() {
  const { results, pagination, isLoading, error, refetch, isRefetching } =
    useRecordAssociationsCurrent({
      toObjectType: "0-1",
      properties: associatedFields,
      pageSize: 5,
    });
  if (isLoading) return <LoadingSpinner label="Loading associated contacts" />;
  if (error) return <Retry refresh={refetch} />;
  return (
    <Flex direction="column" gap="sm">
      {!results.length && (
        <Text>Associate a contact with this deal to see their activity.</Text>
      )}
      {results.map(({ toObjectId, properties: p }) => (
        <Flex key={toObjectId} direction="column" gap="xs">
          <Heading>
            {[p.firstname, p.lastname].filter(Boolean).join(" ") ||
              p.email ||
              "Contact #" + toObjectId}
          </Heading>
          {p.email && (p.firstname || p.lastname) ? (
            <Text>{p.email}</Text>
          ) : null}
          <Activity p={p} />
          <Divider />
        </Flex>
      ))}
      <Flex gap="sm">
        {pagination.hasPreviousPage && (
          <Button
            disabled={isRefetching}
            onClick={() => pagination.previousPage()}
          >
            Previous
          </Button>
        )}
        {pagination.hasNextPage && (
          <Button disabled={isRefetching} onClick={() => pagination.nextPage()}>
            Next
          </Button>
        )}
        <Button
          variant="secondary"
          disabled={isRefetching}
          onClick={() => void refetch()}
        >
          Refresh
        </Button>
      </Flex>
    </Flex>
  );
}
export function Journey({ objectTypeId }: { objectTypeId: string }) {
  if (objectTypeId === "0-3") return <Deal />;
  if (objectTypeId === "0-1") return <Contact />;
  return <Text>Open a Contact or Deal to see CMS activity.</Text>;
}
