import ContactSection from "@/components/sections/ContactSection";
import { pageMetadata } from "@/lib/site";

export const metadata = pageMetadata(
  "/termin",
  "Beratungstermin anfragen",
  "Rufen Sie Umit Elezov in Deutschland an oder senden Sie DMF Talents Ihren Terminwunsch."
);

export default function AppointmentPage() {
  return <ContactSection appointment />;
}
