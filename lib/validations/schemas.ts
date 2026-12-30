import { z } from "zod";
import { extractYouTubeVideoId } from "@/lib/utils/youtube";
import { optionalBusinessPhoneSchema } from "@/lib/validations/phone";

// --- 1. CONTACT FORM SCHEMA ---
export const contactFormSchema = z.object({
  name: z.string().min(2, { message: "Name muss mindestens 2 Zeichen lang sein." }),
  email: z.string().email({ message: "Bitte geben Sie eine gültige E-Mail-Adresse ein." }),
  phone: optionalBusinessPhoneSchema,
  company: z.string().optional(),
  message: z
    .string()
    .min(10, { message: "Ihre Nachricht sollte mindestens 10 Zeichen enthalten." }),
  privacy: z.boolean().refine((val) => val === true, {
    message: "Sie müssen der Datenschutzerklärung zustimmen.",
  }),
  bot_check: z.string().optional(),
});

// --- 2. ADMIN ASSET UPDATE SCHEMA ---
export const assetUpdateSchema = z.object({
  key: z.string().min(1),
  value: z.string().nullable(),
  asset_type: z.enum(["image", "text", "color", "boolean", "video"]),
});

// --- 3. INQUIRY / CANDIDATE CONTACT SCHEMA ---
export const inquiryFormSchema = z.object({
  name: z.string().min(2, { message: "Name muss mindestens 2 Zeichen lang sein." }),
  email: z.string().email({ message: "Bitte geben Sie eine gültige E-Mail-Adresse ein." }),
  phone: optionalBusinessPhoneSchema,
  message: z
    .string()
    .min(10, { message: "Ihre Nachricht sollte mindestens 10 Zeichen enthalten." }),
  privacy: z.boolean().refine((val) => val === true, {
    message: "Sie müssen der Datenschutzerklärung zustimmen.",
  }),
});

// --- 4. CANDIDATE FORM SCHEMA (Full Schema for Admin) ---
export const candidateFormSchema = z.object({
  full_name: z
    .string()
    .trim()
    .max(200)
    .min(2, { message: "Name ist erforderlich (mindestens 2 Zeichen)" }),
  email: z.string().email({ message: "Bitte geben Sie eine gültige E-Mail-Adresse ein." }),
  phone: z.string().max(50).optional(),
  date_of_birth: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, { message: "Ungültiges Datumsformat (YYYY-MM-DD)" })
    .optional()
    .or(z.literal("")),
  category: z.enum(["azubi", "skilled", "seasonal"], { message: "Ungültige Kategorie" }),
  profession: z.string().trim().max(200).optional(),
  experience_years: z
    .number()
    .min(0)
    .max(50, { message: "Erfahrung muss zwischen 0 und 50 Jahren liegen" }),
  german_level: z.enum(["A1", "A2", "B1", "B2", "C1", "C2"], {
    message: "Ungültiges Sprachniveau",
  }),
  pool_stage: z
    .enum(["a_niveau", "b_niveau", "b1_b2_exam", "interview_ready", "in_germany"])
    .optional(),
  cohort: z.string().trim().max(30).optional(),
  visa_status: z.boolean(),
  is_featured: z.boolean(),
  notes: z.string().max(5000).optional(),
  avatar_url: z.string().url().optional().or(z.literal("")),
  video_url: z
    .string()
    .optional()
    .refine(
      (value) => !value || !!extractYouTubeVideoId(value),
      "Bitte einen gültigen YouTube-Link ohne Mustervideo angeben."
    ),
});

// --- 5. POST FORM SCHEMA ---
export const postFormSchema = z.object({
  title: z.string().min(1, { message: "Titel ist erforderlich" }),
  slug: z
    .string()
    .max(200)
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, {
      message: "Nur Kleinbuchstaben, Zahlen und Bindestriche im Slug.",
    }),
  excerpt: z.string().optional(),
  content: z.string().min(1, { message: "Inhalt ist erforderlich" }),
  cover_image: z
    .union([
      z.url(),
      z.string().regex(/^\/images\/[\w/-]+\.(?:jpe?g|png|avif|webp)$/i),
      z.literal(""),
    ])
    .optional(),
  status: z.enum(["draft", "published"], { message: "Ungültiger Status" }),
  meta_title: z.string().optional(),
  meta_description: z.string().optional(),
});

// --- 6. CANDIDATE APPLICATION SCHEMA (Client-side Application Form) ---
export const applicationSchema = z.object({
  fullName: z.string().min(2, { message: "Name muss mindestens 2 Zeichen lang sein" }),
  email: z.string().email({ message: "Ungültige E-Mail-Adresse" }),
  phone: z.string().min(6, { message: "Ungültige Telefonnummer" }),
  program: z.enum(["azubi", "skilled", "seasonal"], { message: "Ungültiges Programm" }),
  message: z.string().optional(),
  // File validation is handled separately in the component for simplicity
  cvFile: z.any().optional(),
});

// Export types based on schemas
export type ContactFormData = z.infer<typeof contactFormSchema>;
export type AssetUpdateData = z.infer<typeof assetUpdateSchema>;
export type InquiryFormData = z.infer<typeof inquiryFormSchema>;
export type CandidateFormData = z.infer<typeof candidateFormSchema>;
export type PostFormData = z.infer<typeof postFormSchema>;
export type ApplicationFormData = z.infer<typeof applicationSchema>;

export const publicationReviewSchema = z.object({
  consent: z.boolean().refine(Boolean, "Bitte Einwilligung und Inhalte bestätigen."),
  consent_note: z
    .string()
    .trim()
    .min(10, "Bitte Nachweis/Datum der Einwilligung angeben.")
    .max(1000),
  valid_until: z
    .string()
    .date()
    .refine(
      (value) => value >= new Date().toISOString().slice(0, 10),
      "Gültigkeit darf nicht in der Vergangenheit liegen."
    ),
  expected_updated_at: z.string().min(1),
});
export type PublicationReviewData = z.infer<typeof publicationReviewSchema>;
