import {
  Model,
  ModelContentBlockDeltaEvent,
  ModelContentBlockStartEvent,
  ModelContentBlockStopEvent,
  ModelMessageStartEvent,
  ModelMessageStopEvent,
  ModelMetadataEvent,
  type BaseModelConfig,
  type Message,
  type ModelStreamEvent,
  type StreamOptions,
} from "@strands-agents/sdk";

export type ScriptedModelStep = {
  text?: string;
  toolCall?: {
    name: string;
    toolUseId?: string;
    input: Record<string, unknown>;
  };
  usage?: {
    inputTokens: number;
    outputTokens: number;
    cacheReadInputTokens?: number;
    cacheWriteInputTokens?: number;
  };
};

export interface ScriptedModelConfig extends BaseModelConfig {
  modelId?: string;
}

export class ScriptedTestModel extends Model<ScriptedModelConfig> {
  private config: ScriptedModelConfig;
  private readonly steps: ScriptedModelStep[];
  public callCount = 0;
  public seenMessages: Message[][] = [];

  public constructor(
    steps: ScriptedModelStep[],
    config: ScriptedModelConfig = { modelId: "test-model" },
  ) {
    super();
    this.steps = steps;
    this.config = config;
  }

  public override updateConfig(modelConfig: ScriptedModelConfig): void {
    this.config = { ...this.config, ...modelConfig };
  }

  public override getConfig(): ScriptedModelConfig {
    return this.config;
  }

  public override async *stream(
    messages: Message[],
    _options?: StreamOptions,
  ): AsyncGenerator<ModelStreamEvent, void, undefined> {
    const idx = this.callCount++;
    this.seenMessages.push([...messages]);
    const step = this.steps[idx] ?? { text: "done" };

    yield new ModelMessageStartEvent({
      type: "modelMessageStartEvent",
      role: "assistant",
    });

    if (step.toolCall) {
      yield new ModelContentBlockStartEvent({
        type: "modelContentBlockStartEvent",
        start: {
          type: "toolUseStart",
          name: step.toolCall.name,
          toolUseId: step.toolCall.toolUseId ?? `tu_${idx + 1}`,
        },
      });
      yield new ModelContentBlockDeltaEvent({
        type: "modelContentBlockDeltaEvent",
        delta: {
          type: "toolUseInputDelta",
          input: JSON.stringify(step.toolCall.input),
        },
      });
      yield new ModelContentBlockStopEvent({
        type: "modelContentBlockStopEvent",
      });
      yield new ModelMessageStopEvent({
        type: "modelMessageStopEvent",
        stopReason: "toolUse",
      });
    } else {
      yield new ModelContentBlockStartEvent({
        type: "modelContentBlockStartEvent",
      });
      yield new ModelContentBlockDeltaEvent({
        type: "modelContentBlockDeltaEvent",
        delta: {
          type: "textDelta",
          text: step.text ?? "ok",
        },
      });
      yield new ModelContentBlockStopEvent({
        type: "modelContentBlockStopEvent",
      });
      yield new ModelMessageStopEvent({
        type: "modelMessageStopEvent",
        stopReason: "endTurn",
      });
    }

    if (step.usage) {
      const totalTokens =
        step.usage.inputTokens +
        step.usage.outputTokens +
        (step.usage.cacheReadInputTokens ?? 0) +
        (step.usage.cacheWriteInputTokens ?? 0);
      yield new ModelMetadataEvent({
        type: "modelMetadataEvent",
        usage: {
          inputTokens: step.usage.inputTokens,
          outputTokens: step.usage.outputTokens,
          totalTokens,
          ...(step.usage.cacheReadInputTokens !== undefined
            ? { cacheReadInputTokens: step.usage.cacheReadInputTokens }
            : {}),
          ...(step.usage.cacheWriteInputTokens !== undefined
            ? { cacheWriteInputTokens: step.usage.cacheWriteInputTokens }
            : {}),
        },
      });
    }
  }
}
