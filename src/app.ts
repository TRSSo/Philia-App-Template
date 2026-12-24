import path from "node:path"
import { App } from "philia/plugin"

/** 模板应用端项目入口 */
export class Project extends App.Project {
  constructor(config: App.IConfig) {
    super(config, path.join(import.meta.dirname, "app"))
  }
}
