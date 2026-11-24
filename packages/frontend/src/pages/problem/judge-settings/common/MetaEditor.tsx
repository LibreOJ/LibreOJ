import React from "react";
import { Form, Input } from "semantic-ui-react";
import { observer } from "mobx-react";

import style from "./MetaEditor.module.less";

import { useLocalizer } from "@/utils/hooks";
import { JudgeInfoProcessor, EditorComponentProps } from "./interface";

const MAX_FULL_SCORE = 100000;

export interface JudgeInfoWithMeta {
  timeLimit?: number;
  memoryLimit?: number;
  fullScore?: number;
  fileIo?: {
    inputFilename: string;
    outputFilename: string;
  };
  runSamples?: boolean;
}

interface MetaEditorOptions {
  // Some of the problem types doesn't have ALL meta props
  enableTimeMemoryLimit: boolean;
  enableFileIo: boolean;
  enableRunSamples: boolean;
}

type MetaEditorProps = EditorComponentProps<JudgeInfoWithMeta, MetaEditorOptions>;

let MetaEditor: React.FC<MetaEditorProps> = props => {
  const _ = useLocalizer("problem_judge_settings");

  const judgeInfo = props.judgeInfo;

  return (
    <div>
      <Form>
        {props.options.enableTimeMemoryLimit && (
          <Form.Group>
            <Form.Field width={8}>
              <label>{_(".meta.time_limit")}</label>
              <Input
                className={style.labeledInput}
                value={judgeInfo.timeLimit == null ? "" : judgeInfo.timeLimit}
                label="ms"
                labelPosition="right"
                icon="clock"
                iconPosition="left"
                onChange={(e, { value }) =>
                  (value === "" || (Number.isSafeInteger(Number(value)) && Number(value) >= 0)) &&
                  props.onUpdateJudgeInfo({ timeLimit: value === "" ? null : Number(value) })
                }
              />
            </Form.Field>
            <Form.Field width={8}>
              <label>{_(".meta.memory_limit")}</label>
              <Input
                className={style.labeledInput}
                value={judgeInfo.memoryLimit == null ? "" : judgeInfo.memoryLimit}
                label="MiB"
                labelPosition="right"
                icon="microchip"
                iconPosition="left"
                onChange={(e, { value }) =>
                  (value === "" || (Number.isSafeInteger(Number(value)) && Number(value) >= 0)) &&
                  props.onUpdateJudgeInfo({ memoryLimit: value === "" ? null : Number(value) })
                }
              />
            </Form.Field>
          </Form.Group>
        )}
        <Form.Group>
          <Form.Field width={8}>
            <label>{_(".meta.full_score")}</label>
            <Input
              className={style.labeledInput}
              placeholder="100"
              value={judgeInfo.fullScore == null ? "" : judgeInfo.fullScore}
              label="pts"
              labelPosition="right"
              icon="trophy"
              iconPosition="left"
              onChange={(e, { value }) =>
                (value === "" ||
                  (Number.isSafeInteger(Number(value)) && Number(value) >= 1 && Number(value) <= MAX_FULL_SCORE)) &&
                props.onUpdateJudgeInfo({ fullScore: value === "" ? null : Number(value) })
              }
            />
          </Form.Field>
        </Form.Group>
        {props.options.enableFileIo && judgeInfo.fileIo && (
          <Form.Group>
            <Form.Field width={8}>
              <label>{_(".meta.input_file")}</label>
              <Input
                value={judgeInfo.fileIo.inputFilename}
                readOnly={!judgeInfo.fileIo}
                icon="sign in"
                iconPosition="left"
                onChange={(e, { value }) =>
                  props.onUpdateJudgeInfo({
                    fileIo: { inputFilename: value, outputFilename: judgeInfo.fileIo.outputFilename }
                  })
                }
              />
            </Form.Field>
            <Form.Field width={8}>
              <label>{_(".meta.output_file")}</label>
              <Input
                value={judgeInfo.fileIo.outputFilename}
                readOnly={!judgeInfo.fileIo}
                icon="sign out"
                iconPosition="left"
                onChange={(e, { value }) =>
                  props.onUpdateJudgeInfo({
                    fileIo: { inputFilename: judgeInfo.fileIo.inputFilename, outputFilename: value }
                  })
                }
              />
            </Form.Field>
          </Form.Group>
        )}
        {(props.options.enableFileIo || props.options.enableRunSamples) && (
          <Form.Group>
            {props.options.enableFileIo && (
              <Form.Checkbox
                className={style.checkbox}
                width={8}
                label={_(".meta.use_standard_io")}
                checked={!judgeInfo.fileIo}
                onChange={(e, { checked }) =>
                  props.onUpdateJudgeInfo({ fileIo: checked ? null : { inputFilename: "", outputFilename: "" } })
                }
              />
            )}
            {props.options.enableRunSamples && (
              <Form.Checkbox
                className={style.checkbox}
                width={8}
                label={_(".meta.run_samples")}
                checked={judgeInfo.runSamples}
                onChange={(e, { checked }) => props.onUpdateJudgeInfo({ runSamples: checked })}
              />
            )}
          </Form.Group>
        )}
      </Form>
    </div>
  );
};

MetaEditor = observer(MetaEditor);

const judgeInfoProcessor: JudgeInfoProcessor<JudgeInfoWithMeta, MetaEditorOptions> = {
  parseJudgeInfo(raw, testData, options) {
    return {
      timeLimit: options.enableTimeMemoryLimit && Number.isSafeInteger(raw.timeLimit) ? raw.timeLimit : null,
      memoryLimit: options.enableTimeMemoryLimit && Number.isSafeInteger(raw.memoryLimit) ? raw.memoryLimit : null,
      fullScore:
        Number.isSafeInteger(raw.fullScore) && raw.fullScore > 0 && raw.fullScore <= MAX_FULL_SCORE
          ? raw.fullScore
          : null,
      fileIo:
        options.enableFileIo &&
        raw.fileIo &&
        typeof raw.fileIo.inputFilename === "string" &&
        typeof raw.fileIo.outputFilename === "string"
          ? {
              inputFilename: raw.fileIo.inputFilename,
              outputFilename: raw.fileIo.outputFilename
            }
          : null,
      runSamples: options.enableRunSamples ? !!raw.runSamples : null
    };
  },
  normalizeJudgeInfo(judgeInfo, options) {
    if (!options.enableTimeMemoryLimit) {
      delete judgeInfo.timeLimit;
      delete judgeInfo.memoryLimit;
    }
    if (judgeInfo.fullScore == null || judgeInfo.fullScore === 100) delete judgeInfo.fullScore;
    if (!judgeInfo.runSamples) delete judgeInfo.runSamples;
    if (!judgeInfo.fileIo) delete judgeInfo.fileIo;
  }
};

export default Object.assign(MetaEditor, judgeInfoProcessor);
