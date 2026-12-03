import { DgitGlobalOption, RepoOptionType } from "@bratel/dgit";
export declare function getFlclashNode(reO: RepoOptionType, reDo?: DgitGlobalOption): Promise<{
  [x: string]: string;
}[] | undefined>;
export declare function genFlclashNode(date: string | undefined): Promise<{
  name: string;
  type: string;
  url: string[];
}[]>;