export function mailSender() {
  return process.env.SMTP_FROM?.trim() || process.env.CONTACT_EMAIL?.trim();
}

export function teamRecipient(appointment = false) {
  return (
    (appointment && process.env.APPOINTMENT_EMAIL?.trim()) || process.env.CONTACT_EMAIL?.trim()
  );
}
