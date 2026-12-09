import fs from "fs";

import { OmittableString } from "@libreoj/judge-protocol";

import { openRegularFileReadOnly } from "./safeFs";

export type { OmittableString } from "@libreoj/judge-protocol";

export async function readFileOmitted(filePath: string, lengthLimit: number): Promise<OmittableString> {
  let file: fs.promises.FileHandle;
  try {
    file = await openRegularFileReadOnly(filePath);
    if (!file) return "";

    const fullLength = (await file.stat()).size;
    if (fullLength === 0) return "";
    if (lengthLimit <= 0) {
      return {
        data: "",
        omittedLength: fullLength
      };
    }

    const buffer = Buffer.allocUnsafe(Math.min(fullLength, lengthLimit));
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    const data = buffer.toString("utf8", 0, bytesRead);
    if (bytesRead < fullLength)
      return {
        data,
        omittedLength: fullLength - bytesRead
      };
    else return data;
  } finally {
    if (file) await file.close();
  }
}

export function stringToOmited(str: string, lengthLimit: number): OmittableString {
  if (str.length <= lengthLimit) return str;

  const omitted = str.length - lengthLimit;
  return {
    data: str.substr(0, lengthLimit),
    omittedLength: omitted
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function isOmittableString(object: any): object is OmittableString {
  return (
    typeof object === "string" ||
    ("data" in object &&
      typeof object.data === "string" &&
      "omittedLength" in object &&
      typeof object.omittedLength === "number")
  );
}

export function omittableStringToString(omittableString: OmittableString) {
  return typeof omittableString === "string" ? omittableString : omittableString.data;
}

export function prependOmittableString(str: string, omittableString: OmittableString, trim = false): OmittableString {
  // eslint-disable-next-line @typescript-eslint/no-shadow
  const trimString = (str: string) => (trim ? str.trim() : str);
  return typeof omittableString === "string"
    ? trimString(str + omittableString)
    : {
        data: trimString(str + omittableString.data),
        omittedLength: omittableString.omittedLength
      };
}
