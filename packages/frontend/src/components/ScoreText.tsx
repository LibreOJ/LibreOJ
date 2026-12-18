import React from "react";

import style from "./ScoreText.module.less";

interface ScoreTextProps {
  score: number;
  fullScore?: number;
}

function getScoreColorIndex(score: number | string, fullScore = 100): number {
  const numericScore = Number(score) || 0;
  const numericFullScore = Number(fullScore);
  if (!(numericFullScore > 0)) return 0;
  const ratio = Math.min(1, Math.max(0, numericScore / numericFullScore));
  return Math.floor(ratio * 10);
}

const ScoreText: React.FC<ScoreTextProps> = props => {
  return <span className={style["score_" + getScoreColorIndex(props.score, props.fullScore)]}>{props.score}</span>;
};

export default ScoreText;

export function getScoreColor(score: number | string, fullScore = 100): string {
  return [
    "#ff4f4f",
    "#ff694f",
    "#f8603a",
    "#fc8354",
    "#fa9231",
    "#f7bb3b",
    "#ecdb44",
    "#e2ec52",
    "#b0d628",
    "#93b127",
    "#25ad40"
  ][getScoreColorIndex(score, fullScore)];
}
