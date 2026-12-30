import { expect, it } from "vitest";
import { readContactForm } from "@/lib/contact/native-form";
import { contactIntakeSchema } from "@/lib/validations/intake";
import {
  contactAutoReplyTemplate,
  inquiryAutoReplyTemplate,
  profileInquiryAutoReplyTemplate,
} from "@/lib/email-templates";

it("preserves the requested time and appointment source through intake validation", () => {
  const form = new FormData();
  form.set("email", "customer@example.org");
  form.set("name", "Test Customer");
  form.set("privacy", "on");
  form.set("message", "Mo 11 Uhr MEZ");
  expect(contactIntakeSchema.parse(readContactForm(form, true))).toMatchObject({
    sourcePath: "/termin",
    message: "Terminanfrage für Umit Elezov: Mo 11 Uhr MEZ",
  });
  expect(readContactForm(form).message).toBe("Mo 11 Uhr MEZ");
});

it("links all consultation invitations to the DMF request form", () => {
  for (const html of [
    contactAutoReplyTemplate("Test"),
    inquiryAutoReplyTemplate("Test"),
    profileInquiryAutoReplyTemplate("Test", "123"),
  ]) {
    expect(html).toContain('href="https://www.dmf-talents.de/termin"');
    expect(html).not.toContain("calendly.com");
  }
});
