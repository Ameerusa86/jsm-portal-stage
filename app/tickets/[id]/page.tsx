import { redirect } from "next/navigation";

export default async function TicketDirectPage({
  params,
}: {
  params: Promise<{ id: string }> | { id: string };
}) {
  const resolvedParams = await params;
  const ticketId = resolvedParams.id;

  // Seamlessly route to the tickets dashboard with this ticket opened in the detail drawer
  redirect(`/tickets?id=${encodeURIComponent(ticketId)}`);
}
