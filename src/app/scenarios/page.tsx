import { redirect } from "next/navigation";

/** Scenarios is a view of Forecast now (Forecast › Scenarios); old links and bookmarks land on it. */
export default function ScenariosRedirect() {
  redirect("/forecast?tab=scenarios");
}
