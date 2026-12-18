import React, { useState } from "react";
import { Menu, Table } from "semantic-ui-react";

import style from "../SubmissionPage.module.less";

import { useLocalizer } from "@/utils/hooks";
import { CodeLanguage } from "@/interfaces/CodeLanguage";
import { OmittableAnsiCodeBox, OmittableString } from "@/components/CodeBox";
import formatFileSize from "@/utils/formatFileSize";
import { ProblemTypeSubmissionViewProps, ProblemTypeSubmissionViewHelper } from "../common/interface";
import FormattableCodeBox from "../common/FormattableCodeBox";

interface SubmissionTestcaseProcessResultCommunication {
  target: string;
  status: string;
  code?: number;
  time?: number;
  memory?: number;
  userError?: OmittableString;
}

interface SubmissionTestcaseResultCommunication {
  testcaseInfo: {
    timeLimit: number;
    memoryLimit: number;
    inputFile: string;
    outputFile?: string;
  };
  status: string;
  score: number;
  time?: number;
  memory?: number;
  input?: OmittableString;
  userError?: OmittableString;
  interactorMessage?: OmittableString;
  systemMessage?: OmittableString;
  processResults?: SubmissionTestcaseProcessResultCommunication[];
}

interface SubmissionContentCommunication {
  language: CodeLanguage;
  codes: Record<string, string>;
  compileAndRunOptions: Record<string, string>;
}

type CommunicationProblemSubmissionViewProps = ProblemTypeSubmissionViewProps<
  SubmissionTestcaseResultCommunication,
  SubmissionContentCommunication
>;

const CommunicationProblemSubmissionView: React.FC<CommunicationProblemSubmissionViewProps> = props => {
  const _ = useLocalizer("submission");
  const codeEntries = Object.entries(props.content.codes || {});
  const [activeTab, setActiveTab] = useState(0);
  const currentEntry = codeEntries[activeTab] || codeEntries[0] || ["", ""];

  return (
    <>
      {codeEntries.length > 1 && (
        <Menu pointing secondary>
          {codeEntries.map(([targetId], i) => (
            <Menu.Item key={targetId} name={targetId} active={activeTab === i} onClick={() => setActiveTab(i)} />
          ))}
        </Menu>
      )}
      <FormattableCodeBox
        key={currentEntry[0]}
        code={currentEntry[1]}
        language={props.content.language}
        ref={props.refDefaultCopyCodeBox}
      />
      {props.getCompilationMessage()}
      {props.getSystemMessage()}
      {props.getSubtasksView(testcaseResult => (
        <>
          <OmittableAnsiCodeBox title={_(".testcase.manager_message")} ansiMessage={testcaseResult.interactorMessage} />
          {Array.isArray(testcaseResult.processResults) && testcaseResult.processResults.length > 1 && (
            <Table celled compact size="small">
              <Table.Header>
                <Table.Row>
                  <Table.HeaderCell>#</Table.HeaderCell>
                  <Table.HeaderCell>{_(".testcase.process_target")}</Table.HeaderCell>
                  <Table.HeaderCell>{_(".testcase.process_status")}</Table.HeaderCell>
                  <Table.HeaderCell>{_(".testcase.process_time")}</Table.HeaderCell>
                  <Table.HeaderCell>{_(".testcase.process_memory")}</Table.HeaderCell>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {testcaseResult.processResults.map((proc, i) => (
                  <Table.Row key={i}>
                    <Table.Cell>{i + 1}</Table.Cell>
                    <Table.Cell>{proc.target}</Table.Cell>
                    <Table.Cell>{proc.status}</Table.Cell>
                    <Table.Cell>{proc.time != null ? `${Math.round(proc.time)} ms` : "-"}</Table.Cell>
                    <Table.Cell>{proc.memory != null ? formatFileSize(proc.memory * 1024, 1) : "-"}</Table.Cell>
                  </Table.Row>
                ))}
              </Table.Body>
            </Table>
          )}
        </>
      ))}
    </>
  );
};

const helper: ProblemTypeSubmissionViewHelper<SubmissionContentCommunication> = {
  getAnswerInfo(content, _) {
    const entries = Object.entries(content.compileAndRunOptions || {});
    return entries.length ? (
      <>
        <table className={style.compileAndRunOptions}>
          <tbody>
            {entries.map(([name, value]) => (
              <tr key={name}>
                <td align="right" className={style.compileAndRunOptionsName}>
                  <strong>{_(`code_language.${content.language}.options.${name}.name`)}</strong>
                </td>
                <td>{_(`code_language.${content.language}.options.${name}.values.${value}`)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </>
    ) : null;
  },
  getHighlightLanguageList(content) {
    return [content.language];
  }
};

export default Object.assign(CommunicationProblemSubmissionView, helper);
