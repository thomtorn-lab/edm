import { LIMITS } from "./config";

/** Public Artist Alerts answers. None of them says whether an address is signed up. */

/** Shown when the visitor is not on the closed test's allowlist. Says nothing about whether the address is signed up. */
export const CLOSED_TEST_MESSAGE = "Artist Alerts is in a closed test, and this email address can't sign up yet.";
/** The public form's answers say whether the artists were saved and whether an email was sent. True for new and existing subscribers alike. */
export const SAVED_EMAIL_SENT_MESSAGE = "Your artists are saved, and we've sent you an email. Check your inbox to confirm or update your Artist Alerts.";
export const SAVED_NO_EMAIL_MESSAGE = "Your artists are saved. We haven't sent a new email: use the link in our latest one to confirm or update your Artist Alerts.";
export const EMAIL_RESENT_MESSAGE = "We've sent the email again. Check your spam folder if you can't find it.";
export const RESEND_LIMIT_MESSAGE = `Your artists are still saved, but we send at most ${LIMITS.maxConfirmEmailsPerAddressPerDay} of these emails a day, so we haven't sent another. Use the link in our latest one.`;
export const NOTHING_TO_RESEND_MESSAGE = "There's no recent email to send again. Choose your artists and press Get alerts.";
export const BUSY_MESSAGE = "We're sending a lot of emails right now, so your artists weren't saved. Please try again in an hour.";
export const RESEND_BUSY_MESSAGE = "We're sending a lot of emails right now, so we haven't sent another. Please try again in an hour.";
export const SEND_FAILED_MESSAGE = "Your artists are saved, but we couldn't send the email. Please try again in a moment.";
export const RESEND_FAILED_MESSAGE = "We couldn't send the email. Please try again in a moment.";
export const RATE_LIMITED_MESSAGE = "Too many requests, so nothing was saved or sent. Please try again in 10 minutes.";
export const MAX_ARTISTS_MESSAGE = `You can follow up to ${LIMITS.maxFollowsPerSubscriber} artists, so these weren't saved.`;
export const MAX_ARTISTS_MANAGE_MESSAGE = `You can follow up to ${LIMITS.maxFollowsPerSubscriber} artists, so nothing was added. Remove some first.`;
export const MAX_REQUESTS_MESSAGE = `You can have up to ${LIMITS.maxPendingRequestsPerSubscriber} open artist requests, so these weren't saved.`;

/** Worded so it is true for every address: it never says whether the address is signed up. */
export const MANAGE_LINK_SENT_MESSAGE = "If this email address gets Artist Alerts, we've sent it a link to manage your artists. It can take a few minutes to arrive. We send at most 3 of these emails a day.";
