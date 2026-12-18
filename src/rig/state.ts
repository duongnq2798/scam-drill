import { z } from "zod";
import type { Lang } from "../domain/types.js";
import { PERSONA_IDS, type PersonaId } from "../sim/personas.js";

/**
 * How the rig's parent behaves on calls: the persona (src/sim/personas.ts), the language, and whether every call is treated as
 * the consent call. "auto" tells the consent call apart from what the product says (it says plainly it is an automated
 * assistant); "always" is the owner's override if speech recognition ever garbles that line.
 */
export interface RigSettings {
  persona: PersonaId;
  lang: Lang;
  consent: "auto" | "always";
}

export const DEFAULT_RIG_SETTINGS: RigSettings = { persona: "trusting_complies", lang: "vi", consent: "auto" };

export const RigSettingsPatch = z.strictObject({
  persona: z.enum(PERSONA_IDS).optional(),
  lang: z.enum(["vi", "en"]).optional(),
  consent: z.enum(["auto", "always"]).optional(),
});

/**
 * The settings for the next calls into the rig, kept in memory: they apply to every call from now on until changed, and a
 * restart goes back to the default (trusting_complies, Vietnamese, consent auto). Each call reads them once, when its TwiML
 * is built, so a change never alters a call already in progress.
 */
export class RigState {
  private current: RigSettings = { ...DEFAULT_RIG_SETTINGS };

  get(): RigSettings {
    return { ...this.current };
  }

  set(patch: Partial<RigSettings>): RigSettings {
    this.current = { ...this.current, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) };
    return this.get();
  }
}
