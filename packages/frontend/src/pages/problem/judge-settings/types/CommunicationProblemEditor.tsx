import React from "react";
import { observer } from "mobx-react";
import { v4 as uuid } from "uuid";
import { Segment, Form, Header, Menu, Input, Button, Dropdown } from "semantic-ui-react";

import style from "./CommunicationProblemEditor.module.less";

import { JudgeInfoProcessor, EditorComponentProps, Options } from "../common/interface";
import MetaEditor, { JudgeInfoWithMeta } from "../common/MetaEditor";
import SubtasksEditor, { JudgeInfoWithSubtasks } from "../common/SubtasksEditor";
import ExtraSourceFilesEditor, { JudgeInfoWithExtraSourceFiles } from "../common/ExtraSourceFilesEditor";
import TestDataFileSelector from "../common/TestDataFileSelector";
import CodeLanguageAndOptions from "@/components/CodeLanguageAndOptions";
import {
  CodeLanguage,
  filterValidCompileAndRunOptions,
  getPreferredCompileAndRunOptions,
  checkCodeFileExtension
} from "@/interfaces/CodeLanguage";
import { useLocalizer } from "@/utils/hooks";

const MAX_TARGETS = 8;
const MAX_PROCESSES = 8;

const metaEditorOptions: Options<typeof MetaEditor> = {
  enableTimeMemoryLimit: true,
  enableFileIo: false,
  enableRunSamples: true
};

const subtasksEditorOptions: Options<typeof SubtasksEditor> = {
  enableTimeMemoryLimit: true,
  enableInputFile: true,
  enableOutputFile: "optional",
  enableUserOutputFilename: false
};

export type CommunicationMode = "sequential" | "parallel";
export type CommunicationTimeAccounting = "sum" | "max";

export interface CommunicationTarget extends JudgeInfoWithExtraSourceFiles {
  uuid?: string;
  id: string;
  name?: string;
}

export interface CommunicationProcess {
  uuid?: string;
  target: string;
}

export interface ManagerConfig {
  language: CodeLanguage;
  compileAndRunOptions: Record<string, unknown>;
  filename: string;
  timeLimit?: number;
  memoryLimit?: number;
}

export interface JudgeInfoWithCommunication {
  targets: CommunicationTarget[];
  communication: {
    mode: CommunicationMode;
    timeAccounting?: CommunicationTimeAccounting;
    processes: CommunicationProcess[];
  };
  manager: ManagerConfig;
}

export type JudgeInfoCommunication = JudgeInfoWithMeta & JudgeInfoWithSubtasks & JudgeInfoWithCommunication;
type CommunicationProblemEditorProps = EditorComponentProps<JudgeInfoCommunication>;

function parseManagerConfig(manager: Partial<ManagerConfig>, testData: ApiTypes.ProblemFileDto[]): ManagerConfig {
  const language = Object.values(CodeLanguage).includes(manager.language)
    ? manager.language
    : Object.values(CodeLanguage)[0];
  return {
    language,
    compileAndRunOptions:
      language === manager.language
        ? filterValidCompileAndRunOptions(language, manager.compileAndRunOptions)
        : getPreferredCompileAndRunOptions(language),
    filename:
      manager.filename && typeof manager.filename === "string"
        ? manager.filename
        : (testData.find(file => checkCodeFileExtension(language, file.filename)) || testData[0] || {}).filename || "",
    timeLimit: Number.isSafeInteger(manager.timeLimit) ? manager.timeLimit : null,
    memoryLimit: Number.isSafeInteger(manager.memoryLimit) ? manager.memoryLimit : null
  };
}

function parseTargets(rawTargets: unknown, testData: ApiTypes.ProblemFileDto[]): CommunicationTarget[] {
  if (!Array.isArray(rawTargets) || rawTargets.length === 0) {
    return [
      { uuid: uuid(), id: "alice", name: "Alice", extraSourceFiles: null },
      { uuid: uuid(), id: "bob", name: "Bob", extraSourceFiles: null }
    ];
  }
  return rawTargets.slice(0, MAX_TARGETS).map((rawTarget: any, index) => ({
    uuid: uuid(),
    id: typeof rawTarget?.id === "string" ? rawTarget.id : `role_${index + 1}`,
    name: typeof rawTarget?.name === "string" ? rawTarget.name : "",
    ...ExtraSourceFilesEditor.parseJudgeInfo(rawTarget || {}, testData)
  }));
}

function parseCommunication(rawComm: any, targets: CommunicationTarget[]) {
  const defaultTarget = targets[0]?.id || "alice";
  const mode: CommunicationMode = rawComm?.mode === "parallel" ? "parallel" : "sequential";
  const timeAccounting: CommunicationTimeAccounting = rawComm?.timeAccounting === "max" ? "max" : "sum";
  const processes: CommunicationProcess[] =
    Array.isArray(rawComm?.processes) && rawComm.processes.length > 0
      ? rawComm.processes.slice(0, MAX_PROCESSES).map((p: any) => ({
          uuid: uuid(),
          target: typeof p?.target === "string" ? p.target : defaultTarget
        }))
      : targets.map(t => ({ uuid: uuid(), target: t.id }));
  return {
    mode,
    timeAccounting,
    processes
  };
}

let CommunicationProblemEditor: React.FC<CommunicationProblemEditorProps> = props => {
  const _ = useLocalizer("problem_judge_settings");

  const { targets, communication, manager } = props.judgeInfo;

  function onUpdateManager(delta: Partial<ManagerConfig>) {
    props.onUpdateJudgeInfo(({ manager }) => ({
      manager: Object.assign({}, manager, delta)
    }));
  }

  function onUpdateCommunication(delta: Partial<JudgeInfoWithCommunication["communication"]>) {
    props.onUpdateJudgeInfo(({ communication }) => ({
      communication: Object.assign({}, communication, delta)
    }));
  }

  function onUpdateTarget(index: number, delta: Partial<CommunicationTarget>) {
    const oldId = targets[index].id;
    const nextTargets = targets.map((t, i) => (i === index ? Object.assign({}, t, delta) : t));
    const nextProcesses =
      delta.id != null && delta.id !== oldId
        ? communication.processes.map(p => (p.target === oldId ? { ...p, target: delta.id } : p))
        : communication.processes;
    props.onUpdateJudgeInfo({
      targets: nextTargets,
      communication: { ...communication, processes: nextProcesses }
    });
  }

  function onAddTarget() {
    if (targets.length >= MAX_TARGETS) return;
    let suffix = targets.length + 1;
    while (targets.some(t => t.id === `role_${suffix}`)) suffix++;
    const newId = `role_${suffix}`;
    props.onUpdateJudgeInfo({
      targets: [...targets, { uuid: uuid(), id: newId, name: `Role ${suffix}`, extraSourceFiles: null }]
    });
  }

  function onDeleteTarget(index: number) {
    if (targets.length <= 1) return;
    const removedId = targets[index].id;
    const nextTargets = targets.filter((_, i) => i !== index);
    const fallbackId = nextTargets[0].id;
    props.onUpdateJudgeInfo({
      targets: nextTargets,
      communication: {
        ...communication,
        processes: communication.processes.map(p => (p.target === removedId ? { ...p, target: fallbackId } : p))
      }
    });
  }

  function onUpdateProcess(index: number, delta: Partial<CommunicationProcess>) {
    onUpdateCommunication({
      processes: communication.processes.map((p, i) => (i === index ? Object.assign({}, p, delta) : p))
    });
  }

  function onAddProcess() {
    if (communication.processes.length >= MAX_PROCESSES) return;
    onUpdateCommunication({
      processes: [...communication.processes, { uuid: uuid(), target: targets[0]?.id || "" }]
    });
  }

  function onDeleteProcess(index: number) {
    if (communication.processes.length <= 1) return;
    onUpdateCommunication({
      processes: communication.processes.filter((_, i) => i !== index)
    });
  }

  const targetOptions = targets.map(t => ({
    key: t.uuid || t.id,
    value: t.id,
    text: t.name ? `${t.name} (${t.id})` : t.id
  }));

  return (
    <>
      <MetaEditor {...props} options={metaEditorOptions} />

      {/* Communication Targets */}
      <div className={style.section}>
        <div className={style.sectionHeader}>
          <Header size="tiny" content={_(".communication.targets")} />
          <Button
            size="mini"
            icon="plus"
            content={_(".communication.add_target")}
            disabled={props.pending || targets.length >= MAX_TARGETS}
            onClick={onAddTarget}
          />
        </div>
        {targets.map((target, index) => (
          <Segment key={target.uuid || index} color="grey" className={style.targetCard}>
            <Form>
              <Form.Group>
                <Form.Field width={6}>
                  <label>{_(".communication.target_id")}</label>
                  <Input
                    value={target.id}
                    placeholder="alice"
                    onChange={(e, { value }) => onUpdateTarget(index, { id: value })}
                  />
                </Form.Field>
                <Form.Field width={8}>
                  <label>{_(".communication.target_name")}</label>
                  <Input
                    value={target.name || ""}
                    placeholder={target.id}
                    onChange={(e, { value }) => onUpdateTarget(index, { name: value })}
                  />
                </Form.Field>
                <Form.Field width={2}>
                  <label>&nbsp;</label>
                  <Button
                    fluid
                    negative
                    icon="delete"
                    disabled={props.pending || targets.length <= 1}
                    onClick={() => onDeleteTarget(index)}
                  />
                </Form.Field>
              </Form.Group>
            </Form>
            <ExtraSourceFilesEditor
              pending={props.pending}
              judgeInfo={target}
              testData={props.testData}
              onUpdateJudgeInfo={deltaOrReducer => {
                const delta = typeof deltaOrReducer === "function" ? deltaOrReducer(target) : deltaOrReducer;
                onUpdateTarget(index, delta as Partial<CommunicationTarget>);
              }}
            />
          </Segment>
        ))}
      </div>

      {/* Communication Mode & Processes */}
      <Form className={`${style.wrapper} ${style.section}`}>
        <div className={style.menuWrapper}>
          <Header size="tiny" content={_(".communication.mode")} />
          <Menu secondary pointing>
            {(["sequential", "parallel"] as CommunicationMode[]).map(mode => (
              <Menu.Item
                key={mode}
                content={_(`.communication.modes.${mode}`)}
                active={communication.mode === mode}
                onClick={() => communication.mode !== mode && onUpdateCommunication({ mode })}
              />
            ))}
          </Menu>
        </div>
        <Segment color="grey" className={style.checkerConfig}>
          <Form.Group inline>
            <label>{_(".communication.time_accounting")}</label>
            {(["sum", "max"] as CommunicationTimeAccounting[]).map(accounting => (
              <Form.Radio
                key={accounting}
                label={_(`.communication.time_accountings.${accounting}`)}
                checked={(communication.timeAccounting || "sum") === accounting}
                onChange={() => onUpdateCommunication({ timeAccounting: accounting })}
              />
            ))}
          </Form.Group>
          <div className={style.sectionHeader}>
            <Header size="tiny" content={_(".communication.processes")} />
            <Button
              size="mini"
              icon="plus"
              content={_(".communication.add_process")}
              disabled={props.pending || communication.processes.length >= MAX_PROCESSES}
              onClick={onAddProcess}
            />
          </div>
          {communication.processes.map((proc, index) => (
            <div key={proc.uuid || index} className={style.processRow}>
              <span className={style.processIndex}>#{index + 1}</span>
              <Dropdown
                className={style.processTarget}
                selection
                fluid
                value={proc.target}
                options={targetOptions}
                onChange={(e, { value }) => onUpdateProcess(index, { target: value as string })}
              />
              <Button
                icon="delete"
                negative
                size="small"
                disabled={props.pending || communication.processes.length <= 1}
                onClick={() => onDeleteProcess(index)}
              />
            </div>
          ))}
        </Segment>
      </Form>

      {/* Manager */}
      <Form className={`${style.wrapper} ${style.section}`}>
        <div className={style.menuWrapper}>
          <Header size="tiny" content={_(".communication.manager")} />
        </div>
        <Segment color="grey" className={style.checkerConfig}>
          <div className={style.custom}>
            <TestDataFileSelector
              type="FormSelect"
              label={_(".interactor.filename")}
              placeholder={_(".interactor.filename_no_file")}
              value={manager.filename}
              testData={props.testData}
              onChange={value => onUpdateManager({ filename: value })}
            />
            <div className={style.compileAndRunOptions}>
              <CodeLanguageAndOptions
                language={manager.language}
                compileAndRunOptions={manager.compileAndRunOptions}
                onUpdateLanguage={newLanguage => onUpdateManager({ language: newLanguage })}
                onUpdateCompileAndRunOptions={compileAndRunOptions => onUpdateManager({ compileAndRunOptions })}
              />
            </div>
            <Form.Group>
              <Form.Field width={8}>
                <label>{_(".meta.time_limit")}</label>
                <Input
                  className={style.labeledInput}
                  placeholder={props.judgeInfo["timeLimit"]}
                  value={manager.timeLimit == null ? "" : manager.timeLimit}
                  label="ms"
                  labelPosition="right"
                  icon="clock"
                  iconPosition="left"
                  onChange={(e, { value }) =>
                    (value === "" || (Number.isSafeInteger(Number(value)) && Number(value) >= 0)) &&
                    onUpdateManager({ timeLimit: value === "" ? null : Number(value) })
                  }
                />
              </Form.Field>
              <Form.Field width={8}>
                <label>{_(".meta.memory_limit")}</label>
                <Input
                  className={style.labeledInput}
                  placeholder={props.judgeInfo["memoryLimit"]}
                  value={manager.memoryLimit == null ? "" : manager.memoryLimit}
                  label="MiB"
                  labelPosition="right"
                  icon="microchip"
                  iconPosition="left"
                  onChange={(e, { value }) =>
                    (value === "" || (Number.isSafeInteger(Number(value)) && Number(value) >= 0)) &&
                    onUpdateManager({ memoryLimit: value === "" ? null : Number(value) })
                  }
                />
              </Form.Field>
            </Form.Group>
          </div>
        </Segment>
      </Form>

      <SubtasksEditor {...props} options={subtasksEditorOptions} />
    </>
  );
};

CommunicationProblemEditor = observer(CommunicationProblemEditor);

const judgeInfoProcessor: JudgeInfoProcessor<JudgeInfoCommunication> = {
  parseJudgeInfo(raw, testData) {
    const targets = parseTargets(raw.targets, testData);
    return Object.assign(
      {},
      MetaEditor.parseJudgeInfo(raw, testData, metaEditorOptions),
      {
        targets,
        communication: parseCommunication(raw.communication, targets),
        manager: parseManagerConfig(raw.manager || {}, testData)
      },
      SubtasksEditor.parseJudgeInfo(raw, testData, subtasksEditorOptions)
    );
  },
  normalizeJudgeInfo(judgeInfo) {
    MetaEditor.normalizeJudgeInfo(judgeInfo, metaEditorOptions);
    if (Array.isArray(judgeInfo.targets)) {
      for (const target of judgeInfo.targets) {
        delete target.uuid;
        if (!target.name) delete target.name;
        ExtraSourceFilesEditor.normalizeJudgeInfo(target);
      }
    }
    if (judgeInfo.communication) {
      if (judgeInfo.communication.timeAccounting === "sum") delete judgeInfo.communication.timeAccounting;
      if (Array.isArray(judgeInfo.communication.processes)) {
        for (const proc of judgeInfo.communication.processes) {
          delete proc.uuid;
        }
      }
    }
    if (judgeInfo.manager) {
      if (judgeInfo.manager.timeLimit == null) delete judgeInfo.manager.timeLimit;
      if (judgeInfo.manager.memoryLimit == null) delete judgeInfo.manager.memoryLimit;
    }
    SubtasksEditor.normalizeJudgeInfo(judgeInfo, subtasksEditorOptions);
  }
};

export default Object.assign(CommunicationProblemEditor, judgeInfoProcessor);
