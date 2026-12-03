import { providerDisconnectExplanation, readProviderDisconnected } from "./provider-disconnects";
import * as fs from "fs";
import * as path from "path";
import { isValidTwoStepPin } from "./two-step-pin";
import { WHATSAPP_SIGNUP_WARNING_CODES } from "@parallext/shared";

const messages = (lang: string) =>
    JSON.parse(fs.readFileSync(path.join(__dirname, "../../../../../messages", `${lang}.json`), "utf8"));

/**
 * Numbers Meta disconnected on its side (`providerDisconnected` on the status
 * endpoint) — the coexistence number whose app was not opened for 14 days used
 * to keep saying "Conectado".
 */
describe("readProviderDisconnected", () => {
    it("reads both response shapes and labels each number", () => {
        const entry = { accountId: "1", displayName: "Tienda", displayPhoneNumber: "+57 300", event: "PARTNER_REMOVED", reason: "PRIMARY_INACTIVITY", at: "2026-11-01T00:00:00.000Z" };
        const wrapped = readProviderDisconnected({ success: true, data: { providerDisconnected: [entry] } });
        expect(wrapped).toEqual([{ accountId: "1", label: "Tienda (+57 300)", event: "PARTNER_REMOVED", reason: "PRIMARY_INACTIVITY", at: "2026-11-01T00:00:00.000Z" }]);
        expect(readProviderDisconnected({ providerDisconnected: [entry] })).toEqual(wrapped);
    });

    it("answers [] for anything else", () => {
        for (const status of [null, undefined, "x", {}, { data: { providerDisconnected: "no" } }, { providerDisconnected: [{ accountId: 1 }] }]) {
            expect(readProviderDisconnected(status)).toEqual([]);
        }
    });
});

describe("providerDisconnectExplanation", () => {
    it("prefers Meta's reason, then the event, then the generic copy", () => {
        expect(providerDisconnectExplanation({ event: "PARTNER_REMOVED", reason: "PRIMARY_INACTIVITY" })).toBe("PRIMARY_INACTIVITY");
        expect(providerDisconnectExplanation({ event: "PARTNER_REMOVED", reason: "CHANGE_NUMBER" })).toBe("PARTNER_REMOVED");
        expect(providerDisconnectExplanation({ event: "SOMETHING_NEW", reason: null })).toBe("generic");
    });
});

describe("the two-step PIN", () => {
    it("is exactly six digits", () => {
        expect(isValidTwoStepPin("482913")).toBe(true);
        for (const pin of ["", "12345", "1234567", "12345a", " 123456"]) expect(isValidTwoStepPin(pin)).toBe(false);
    });
});

describe("copy exists in the four languages", () => {
    it.each(["es", "en", "pt", "fr"])("%s has every signup warning, the PIN field and every disconnect explanation", (lang) => {
        const wa = messages(lang).channels.whatsapp;
        for (const code of WHATSAPP_SIGNUP_WARNING_CODES) expect(typeof wa.warnings.codes[code]).toBe("string");
        for (const key of ["label", "help", "invalid"]) expect(typeof wa.twoStepPin[key]).toBe("string");
        for (const key of ["PRIMARY_INACTIVITY", "ACCOUNT_DISCONNECTED", "PARTNER_REMOVED", "PARTNER_APP_UNINSTALLED", "ACCOUNT_DELETED", "generic"]) {
            expect(typeof wa.providerDisconnected.reasons[key]).toBe("string");
        }
    });
});
