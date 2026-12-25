import type { SetItemEffect } from "@flowgraph/db";
import {
  MAX_EFFECTS_PER_SET,
  defaultSetEffectParams,
  setEffectKindSchema,
  setEffectParamsSchemas,
  setEffectSchema,
  type CreateSetEffectInput,
  type SetEffectDto,
  type SetEffectParams,
  type UpdateSetEffectInput,
} from "@flowgraph/contracts";

import { SetItemNotFoundError, SetNotFoundError } from "./set.service.js";
import type { NewSetEffect, SetEffectRepository } from "./set-effect.repository.js";

/**
 * Effect clips on set items — ADR-0015.
 *
 * Plain class, plain interfaces, no framework types — ADR-0002 rule 3.
 */

export class SetEffectNotFoundError extends Error {
  constructor(readonly effectId: string) {
    super(`Set effect ${effectId} not found`);
    this.name = "SetEffectNotFoundError";
  }
}

export class SetEffectLimitError extends Error {
  constructor(readonly limit: number) {
    super(`A set can hold at most ${limit} effects. Remove one to add another.`);
    this.name = "SetEffectLimitError";
  }
}

/** Raised when an update carries the parameters of a different kind. */
export class SetEffectParamsMismatchError extends Error {
  constructor(readonly kind: string) {
    super(`These are not the parameters of a ${kind} effect`);
    this.name = "SetEffectParamsMismatchError";
  }
}

export class SetEffectService {
  constructor(private readonly repository: SetEffectRepository) {}

  async listEffects(workspaceId: string, setId: string): Promise<SetEffectDto[]> {
    const effects = await this.repository.listEffects(workspaceId, setId);
    if (effects === null) throw new SetNotFoundError(setId);
    return effects.map(toEffectDto);
  }

  async createEffect(
    workspaceId: string,
    setId: string,
    input: CreateSetEffectInput,
  ): Promise<SetEffectDto> {
    const result = await this.repository.createEffect(
      workspaceId,
      setId,
      newEffect(input, input.setItemId),
      MAX_EFFECTS_PER_SET,
    );

    if (result.kind === "set-not-found") throw new SetNotFoundError(setId);
    if (result.kind === "item-not-found") throw new SetItemNotFoundError(result.itemId);
    if (result.kind === "limit-reached") throw new SetEffectLimitError(MAX_EFFECTS_PER_SET);
    return toEffectDto(result.effect);
  }

  async updateEffect(
    workspaceId: string,
    setId: string,
    effectId: string,
    input: UpdateSetEffectInput,
  ): Promise<SetEffectDto> {
    // Read ahead of the write, outside its transaction, which is safe for the
    // one thing taken from it: an effect's kind never changes.
    const existing = await this.repository.findEffect(workspaceId, setId, effectId);
    if (!existing) throw new SetEffectNotFoundError(effectId);
    if (input.params !== undefined) assertParamsOfKind(existing.kind, input.params);

    const result = await this.repository.updateEffect(workspaceId, setId, effectId, input);

    if (result.kind === "effect-not-found") throw new SetEffectNotFoundError(effectId);
    if (result.kind === "item-not-found") throw new SetItemNotFoundError(result.itemId);
    return toEffectDto(result.effect);
  }

  async deleteEffect(workspaceId: string, setId: string, effectId: string): Promise<void> {
    if (!(await this.repository.deleteEffect(workspaceId, setId, effectId))) {
      // One answer for "no such set" and "no such effect", as for items:
      // telling them apart would say whether a set id from another workspace
      // exists.
      throw new SetEffectNotFoundError(effectId);
    }
  }
}

/** An effect as it is to be stored: with its kind's defaults where it was sent none. */
export function newEffect(
  input: Omit<CreateSetEffectInput, "setItemId">,
  setItemId: string,
): NewSetEffect {
  return {
    setItemId,
    kind: input.kind,
    startSeconds: input.startSeconds,
    durationSeconds: input.durationSeconds,
    params: input.params ?? defaultSetEffectParams[input.kind],
  };
}

export function assertParamsOfKind(storedKind: string, params: SetEffectParams): void {
  const kind = setEffectKindSchema.parse(storedKind);
  if (!setEffectParamsSchemas[kind].safeParse(params).success) {
    throw new SetEffectParamsMismatchError(kind);
  }
}

/**
 * Re-validated on the way out. `kind` is text and `params` is JSON in the
 * database, so the type system cannot vouch that they agree. Parsing here means
 * a malformed row fails loudly at the server rather than reaching a player that
 * trusts the contract.
 */
export function toEffectDto(effect: SetItemEffect): SetEffectDto {
  return setEffectSchema.parse({
    id: effect.id,
    setId: effect.setId,
    setItemId: effect.setItemId,
    kind: effect.kind,
    startSeconds: Number(effect.startSeconds),
    durationSeconds: Number(effect.durationSeconds),
    params: effect.params,
    createdAt: effect.createdAt.toISOString(),
    updatedAt: effect.updatedAt.toISOString(),
  });
}
