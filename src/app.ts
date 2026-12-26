import path from "node:path"
import { App } from "philia/plugin"
import * as Philia from "philia/project/project/philia.js"
import {
  createCommandConfigSchema,
  createLoggerConfigSchema,
  createPhiliaRpcSchema,
  type PhiliaJsonSchema,
  toPlainJsonSchema,
} from "philia/project/schema"
import { renderCreateWizard, renderSettingsMenu } from "philia/project/schema/tui.js"

export interface IConfig extends App.IConfig {
  /** 绑定 TypeScript 插件目录名 */
  plugin?: string
}

/** 模板应用端项目入口 */
export class Project extends App.Project {
  declare config: IConfig

  constructor(config: IConfig) {
    super(config, path.join(import.meta.dirname, "app"))
  }

  static override getConfigSchema(
    name = "Template",
  ): ReturnType<typeof App.Project.getConfigSchema> {
    const schema: PhiliaJsonSchema = {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      title: `${name} TypeScript 应用插件配置`,
      required: ["id", "name", "command", "philia"],
      properties: {
        id: {
          type: "string",
          minLength: 1,
          format: "ulid",
          title: "项目实例 ID",
          "x-philia": {
            autoGenerate: "ulid",
            order: 1,
            readonly: true,
            title: "项目实例 ID",
            widget: "hidden",
          },
        },
        name: {
          type: "string",
          minLength: 1,
          default: name,
          title: "应用插件名称",
          "x-philia": {
            order: 2,
            readonly: true,
            skipInWizard: true,
            title: "应用插件名称",
          },
        },
        plugin: {
          type: "string",
          default: name,
          title: "绑定 TypeScript 插件目录名",
          "x-philia": {
            omitIfEmpty: true,
            order: 3,
            readonly: true,
            skipInWizard: true,
            title: "绑定 TypeScript 插件目录名",
          },
        },
        command: toPlainJsonSchema(createCommandConfigSchema()),
        philia: toPlainJsonSchema(createPhiliaRpcSchema("Impl")),
        logger: toPlainJsonSchema(createLoggerConfigSchema()),
      },
      "x-philia": {
        title: `${name} TypeScript 应用插件配置`,
      },
    }
    return schema as unknown as ReturnType<typeof App.Project.getConfigSchema>
  }

  static override async createConfig(name = "Template"): Promise<IConfig> {
    return renderCreateWizard<IConfig>(Project.getConfigSchema(name), {
      resolveSource: Philia.Project.resolveDynamicSource,
      initialValues: {
        name,
        plugin: name,
      },
    })
  }

  static async editConfig(config: IConfig): Promise<IConfig> {
    return (
      (await renderSettingsMenu<IConfig>(
        Project.getConfigSchema(config.name || "Template"),
        config,
        {
          resolveSource: Philia.Project.resolveDynamicSource,
        },
      )) ?? config
    )
  }
}

export default Project
