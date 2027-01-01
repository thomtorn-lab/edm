import { CONTACT_EMAIL } from "../emailSignature";
import { LIMITS } from "./config";

/** Public Artist Alerts answers. None of them says whether an address is signed up. */

/** Shown when the visitor is not on the closed test's allowlist. Says nothing about whether the address is signed up. */
export const CLOSED_TEST_MESSAGE = "Artist Alerts is in a closed test, and this email address can't sign up yet.";
/** The public form's answers. They depend on earlier use of the form for the address, never on whether it is signed up. */
export const SAVED_EMAIL_SENT_MESSAGE = "Check your inbox for a link to confirm or update your Artist Alerts.";
export const SAVED_NO_EMAIL_MESSAGE = "Selection saved. Use the link in our latest email to review your selections.";
export const EMAIL_RESENT_MESSAGE = "Email sent again. Check your inbox or spam folder.";
export const RESEND_LIMIT_MESSAGE = `No new email sent. We send up to ${LIMITS.maxConfirmEmailsPerAddressPerDay} a day. Use the link in our latest email.`;
export const NOTHING_TO_RESEND_MESSAGE = "No recent email to send again. Choose your artists and save them.";
export const BUSY_MESSAGE = "We're sending a lot of emails right now. Your artists weren't saved. Please try again in an hour.";
export const RESEND_BUSY_MESSAGE = "We're sending a lot of emails right now. No new email sent. Please try again in an hour.";
export const SEND_FAILED_MESSAGE = "Artists saved, but the email couldn't be sent. Please try again in a moment.";
export const RESEND_FAILED_MESSAGE = "The email couldn't be sent. Please try again in a moment.";
export const RATE_LIMITED_MESSAGE = "Too many requests. Nothing was saved or sent. Please try again in 10 minutes.";
export const MAX_ARTISTS_MESSAGE = `You can follow up to ${LIMITS.maxFollowsPerSubscriber} artists. These weren't saved.`;
export const MAX_ARTISTS_MANAGE_MESSAGE = `You can follow up to ${LIMITS.maxFollowsPerSubscriber} artists. Nothing was added. Remove some first.`;
export const MAX_REQUESTS_MESSAGE = `You can have up to ${LIMITS.maxPendingRequestsPerSubscriber} open artist requests. These weren't saved.`;

/** Worded so it is true for every address: it never says whether the address is signed up. */
export const MANAGE_LINK_SENT_MESSAGE = [
  "If this address has a confirmed Artist Alerts subscription and the email limit has not been reached, we'll send you a management link.",
  `We send up to ${LIMITS.maxConfirmEmailsPerAddressPerDay} management emails per address within 24 hours. You can also use the link in an earlier event alert or management email.`,
  `If you cannot access your subscription, contact ${CONTACT_EMAIL}.`,
].join("\n");
