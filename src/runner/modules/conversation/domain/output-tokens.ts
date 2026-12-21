export type DecodeState = {
  startedAt: number | null;
  characters: number;
  confirmed: number | null;
  endedAt: number | null;
};
export type OutputTokens = {
  finished: number;
  characters: number;
  confirmed: number | null;
  decode: DecodeState;
};
export type OutputDecode = {
  tokens: number;
  ms: number;
  streaming: boolean;
};
export type CountedOutput =
  | { kind: "message_start" }
  | { kind: "text_delta"; text: string }
  | { kind: "output_chars"; characters: number }
  | { kind: "message_usage"; outputTokens: number }
  | { kind: "message_closed" };

export const emptyDecodeState: DecodeState = {
  startedAt: null,
  characters: 0,
  confirmed: null,
  endedAt: null,
};

export const emptyOutputTokens: OutputTokens = {
  finished: 0,
  characters: 0,
  confirmed: null,
  decode: emptyDecodeState,
};

export function countOutputTokens(
  state: OutputTokens,
  output: CountedOutput,
  at: number,
): OutputTokens {
  if (output.kind === "message_start")
    return {
      finished: outputTokenTotal(state),
      characters: 0,
      confirmed: null,
      decode: emptyDecodeState,
    };
  if (output.kind === "message_usage")
    return {
      ...state,
      confirmed: output.outputTokens,
      decode: {
        ...state.decode,
        confirmed: output.outputTokens,
        endedAt:
          state.decode.startedAt !== null && state.decode.endedAt === null
            ? at
            : state.decode.endedAt,
      },
    };
  if (output.kind === "message_closed")
    return state.decode.startedAt !== null && state.decode.endedAt === null
      ? { ...state, decode: { ...state.decode, endedAt: at } }
      : state;
  const characters =
    output.kind === "text_delta" ? Array.from(output.text).length : output.characters;
  return {
    ...state,
    characters: state.characters + characters,
    decode: {
      ...state.decode,
      startedAt: state.decode.startedAt === null && characters > 0 ? at : state.decode.startedAt,
      characters: state.decode.characters + characters,
    },
  };
}

export function outputTokenTotal(state: OutputTokens): number {
  return state.finished + (state.confirmed ?? Math.ceil(state.characters / 4));
}

export function outputDecode(state: OutputTokens, now: number): OutputDecode | null {
  return decodeMaterial(state.decode, now);
}

export function decodeMaterial(decode: DecodeState, now: number): OutputDecode | null {
  if (decode.startedAt === null) return null;
  return {
    tokens: decode.confirmed ?? Math.ceil(decode.characters / 4),
    ms: Math.max(0, (decode.endedAt ?? now) - decode.startedAt),
    streaming: decode.endedAt === null,
  };
}
