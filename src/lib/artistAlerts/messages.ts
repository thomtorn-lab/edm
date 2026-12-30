import { LIMITS } from "./config";

/** Public Artist Alerts answers. None of them says whether an address is signed up. */

/** Shown when the visitor is not on the closed test's allowlist. Says nothing about whether the address is signed up. */
export const CLOSED_TEST_MESSAGE = "Artist Alerts is in a closed test, and this email address can't sign up yet.";
/** True for new and existing subscribers alike: an unused link in either's latest email leads to the page where artists can be added directly. */
export const ADDRESS_LIMIT_MESSAGE = `We send at most ${LIMITS.maxConfirmEmailsPerAddressPerDay} emails a day to each address, and this one has reached the limit, so these artists weren't added. If you haven't used the link in our latest email yet, open it to add them there. Otherwise, try again 24 hours after it was sent.`;
export const BUSY_MESSAGE = "We're sending a lot of emails right now. Please try again in an hour.";

/** Worded so it is true for every address: it never says whether the address is signed up. */
export const MANAGE_LINK_SENT_MESSAGE = "If this email address gets Artist Alerts, we've sent it a link to manage your artists. It can take a few minutes to arrive. We send at most 3 of these emails a day.";
