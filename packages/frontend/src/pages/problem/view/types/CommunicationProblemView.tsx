import React from "react";
import { Icon, Label } from "semantic-ui-react";
import { observer } from "mobx-react";

import { CodeLanguage } from "@/interfaces/CodeLanguage";
import CodeEditor from "@/components/LazyCodeEditor";

import { JudgeInfoCommunication } from "../../judge-settings/types/CommunicationProblemEditor";
import { ProblemTypeLabelsProps, ProblemTypeSubmitViewProps, ProblemTypeView } from "../common/interface";
import SubmitViewFrame from "../common/SubmitViewFrame";
import TabbedEditor from "../common/TabbedEditor";
import CodeLanguageAndOptions from "../common/CodeLanguageAndOptions";
import { getLimit, hasAnySubtaskTestcase } from "../common";

type CommunicationProblemLabelsProps = ProblemTypeLabelsProps<JudgeInfoCommunication>;

const CommunicationProblemLabels: React.FC<CommunicationProblemLabelsProps> = React.memo(props => {
  const timeLimit = getLimit(props.judgeInfo, "timeLimit");
  const memoryLimit = getLimit(props.judgeInfo, "memoryLimit");

  return (
    <>
      {timeLimit && (
        <Label size={props.size} color="pink">
          <Icon name="clock" />
          {timeLimit + " ms"}
        </Label>
      )}
      {memoryLimit && (
        <Label size={props.size} color="blue">
          <Icon name="microchip" />
          {memoryLimit + " MiB"}
        </Label>
      )}
    </>
  );
});

interface SubmissionContent {
  language: CodeLanguage;
  codes: Record<string, string>;
  compileAndRunOptions: any;
  skipSamples?: boolean;
}

type CommunicationProblemSubmitViewProps = ProblemTypeSubmitViewProps<JudgeInfoCommunication, SubmissionContent>;

let CommunicationProblemSubmitView: React.FC<CommunicationProblemSubmitViewProps> = props => {
  const targets =
    Array.isArray(props.judgeInfo?.targets) && props.judgeInfo.targets.length > 0
      ? props.judgeInfo.targets
      : [{ id: "solution", name: "Solution" }];

  const codes = props.submissionContent.codes || {};
  const submitDisabled = targets.some(t => !(codes[t.id] || "").trim());

  return (
    <>
      <SubmitViewFrame
        {...props}
        fullScore={props.judgeInfo.fullScore}
        showSkipSamples={props.judgeInfo.runSamples}
        mainContent={
          <SubmitViewFrame.EditorWrapper>
            {targets.length === 1 ? (
              <CodeEditor
                language={props.submissionContent.language}
                value={codes[targets[0].id] || ""}
                onChange={newValue => props.onUpdateSubmissionContent(`codes.${targets[0].id}`, newValue)}
              />
            ) : (
              <TabbedEditor
                tabs={targets.map(target => ({
                  title: target.name || target.id,
                  icon: "file code outline",
                  language: props.submissionContent.language,
                  initialContent: codes[target.id] || ""
                }))}
                onChange={(i, newValue) => props.onUpdateSubmissionContent(`codes.${targets[i].id}`, newValue)}
              />
            )}
          </SubmitViewFrame.EditorWrapper>
        }
        sidebarContent={
          <>
            <CodeLanguageAndOptions objectPath="" {...props} />
          </>
        }
        submitDisabled={submitDisabled}
      />
    </>
  );
};

CommunicationProblemSubmitView = observer(CommunicationProblemSubmitView);

const communicationProblemViews: ProblemTypeView<JudgeInfoCommunication> = {
  Labels: CommunicationProblemLabels,
  SubmitView: CommunicationProblemSubmitView,
  getDefaultSubmissionContent: () =>
    Object.assign(
      {
        codes: {}
      },
      CodeLanguageAndOptions.getDefault()
    ),
  isSubmittable: judgeInfo =>
    hasAnySubtaskTestcase(judgeInfo) &&
    Array.isArray(judgeInfo?.targets) &&
    judgeInfo.targets.length > 0 &&
    Array.isArray(judgeInfo?.communication?.processes) &&
    judgeInfo.communication.processes.length > 0 &&
    !!judgeInfo?.manager?.filename,
  enableStatistics: () => true
};

export default communicationProblemViews;
