import { redirect } from "next/navigation";

// The create-room form is gone (see components/useCreateRoom.ts). Old links
// land on the scenario, whose button opens the room directly.
export default function CreateRoomRedirect({ searchParams }: { searchParams: { scenario?: string | string[] } }) {
  const id = searchParams.scenario;
  redirect(typeof id === "string" && id ? `/scenarios/${encodeURIComponent(id)}` : "/scenarios");
}
