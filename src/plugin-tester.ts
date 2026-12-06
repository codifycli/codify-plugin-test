import {
  ImportResponseData,
  PlanResponseData,
  ResourceConfig,
  ResourceOperation,
} from '@codifycli/schemas';
import chalk from 'chalk';
import unionBy from 'lodash.unionby';

import { PluginProcess } from './plugin-process.js';
import { appliesToCurrentPlatform, splitUserConfig } from './utils.js';

export interface FullTestOptions {
  skipUninstall?: boolean,
  skipImport?: boolean,

  // Ensure these resources are installed before testing starts. Will install if missing, but never destroy after.
  prerequisites?: ResourceConfig[],

  validatePlan?: (plans: PlanResponseData[]) => Promise<void> | void
  validateApply?: (plans: PlanResponseData[]) => Promise<void> | void,
  validateDestroy?: (plans: PlanResponseData[]) => Promise<void> | void,
  validateImport?: (importResults: (ImportResponseData['result'][0])[]) => Promise<void> | void,
  testModify?: {
    modifiedConfigs: ResourceConfig[],
    validateModify?: (plans: PlanResponseData[]) => Promise<void> | void,
  }
}

export class PluginTester {
  static async fullTest(
    pluginPath: string,
    configs: ResourceConfig[],
    options?: FullTestOptions,
  ): Promise<void> {
    configs = configs.filter((c) => appliesToCurrentPlatform(c));
    const modifiedConfigs = options?.testModify?.modifiedConfigs.filter((c) => appliesToCurrentPlatform(c));
    const ids = configs
      .map((c) => `${c.type}${c.name ? `.${c.name}` : ''}`)
      .join(', ')
    console.info(chalk.cyan(`Starting full test of [ ${ids} ]...`));

    const { skipUninstall = false } = options ?? {}

    if (options?.prerequisites?.length) {
      await this.ensurePrerequisites(pluginPath, options.prerequisites);
    }

    // Uninstall also runs when a phase fails, so a failed test doesn't leave resources installed for the next one
    let failed = false;
    try {
      const plugin = new PluginProcess(pluginPath);

      try {
        const resourceTypes = await this.initializeAndValidate(plugin, configs);

        await this.validateExampleAndDefaultConfigs(plugin, configs, resourceTypes);

        console.info(chalk.cyan('Testing plan...'))
        const plans = await this.planConfigs(plugin, configs);

        if (options?.validatePlan) {
          await options.validatePlan(plans);
        }

        console.info(chalk.cyan('Testing apply...'))
        await this.applyPlans(plugin, plans);

        if (options?.validateApply) {
          await options.validateApply(plans);
        }
      } finally {
        plugin.kill();
      }

      if (!options?.skipImport) {
        await this.runImportPhase(pluginPath, configs, options?.validateImport);
      }

      if (options?.testModify && modifiedConfigs) {
        await this.runModifyPhase(pluginPath, { ...options.testModify, modifiedConfigs });
      }
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      if (!skipUninstall) {
        // We need to add unique names to multiple configs with the same type or else it breaks the unionBy below.
        const configsWithNames = this.addNamesToConfigs(configs);
        const modifiedConfigsWithNames = this.addNamesToConfigs(modifiedConfigs ?? [])

        const id = (config: ResourceConfig) => config.type + (config.name ? `.${config.name}` : '')

        const configsToDestroy = unionBy(modifiedConfigsWithNames, configsWithNames, id);
        try {
          // validateDestroy only checks a test that succeeded
          await this.uninstall(pluginPath, configsToDestroy.toReversed(), failed ? undefined : options);
        } catch (error) {
          // Don't hide the error that failed the test
          if (!failed) throw error;
          console.error(chalk.red(`Uninstall after the failed test also failed: ${error}`));
        }
      }
    }
  }

  static async install(pluginPath: string, configs: ResourceConfig[]) {
    const plugin = new PluginProcess(pluginPath);

    try {
      await this.initializeAndValidate(plugin, configs);

      console.info(chalk.cyan('Testing plan...'))
      const plans = await this.planConfigs(plugin, configs);

      console.info(chalk.cyan('Testing apply...'))
      await this.applyPlans(plugin, plans);
    } finally {
      plugin.kill();
    }
  }

  static async uninstall(pluginPath: string, configs: ResourceConfig[], options?: {
    validateDestroy?: (plans: PlanResponseData[]) => Promise<void> | void
  }) {
    const destroyPlugin = new PluginProcess(pluginPath);

    try {
      await destroyPlugin.initialize();
      console.info(chalk.cyan('Testing destroy...'))

      const plans = [];
      for (const config of configs) {
        const { coreParameters, parameters } = splitUserConfig(config);

        plans.push(await destroyPlugin.plan({
          core: coreParameters,
          isStateful: true,
          state: parameters,
          desired: undefined
        }))
      }

      for (const plan of plans) {
        if (plan.operation !== ResourceOperation.DESTROY && plan.operation !== ResourceOperation.NOOP) {
          throw new Error(`Expect resource operation to be 'destroy' but instead received plan: \n ${JSON.stringify(plans, null, 2)}`)
        }

        await destroyPlugin.apply({
          planId: plan.planId
        });
      }

      if (options?.validateDestroy) {
        await options.validateDestroy(plans);
      }
    } finally {
      destroyPlugin.kill();
    }
  }

  private static async ensurePrerequisites(pluginPath: string, prerequisites: ResourceConfig[]): Promise<void> {
    prerequisites = prerequisites.filter((c) => appliesToCurrentPlatform(c));
    if (prerequisites.length === 0) return;

    const ids = prerequisites.map((c) => `${c.type}${c.name ? `.${c.name}` : ''}`).join(', ');
    console.info(chalk.cyan(`Checking prerequisites [ ${ids} ]...`));

    const plugin = new PluginProcess(pluginPath);
    try {
      const initializeResult = await plugin.initialize();

      const unsupportedConfigs = prerequisites.filter((c) =>
        !initializeResult.resourceDefinitions.some((rd) => rd.type === c.type)
      )
      if (unsupportedConfigs.length > 0) {
        throw new Error(`The plugin does not support the following prerequisite configs:\n ${JSON.stringify(unsupportedConfigs, null, 2)}`)
      }

      const validate = await plugin.validate({
        configs: prerequisites.map((c) => {
          const { coreParameters, parameters } = splitUserConfig(c)
          return { core: coreParameters, parameters };
        })
      });

      const invalidConfigs = validate.resourceValidations.filter((v) => !v.isValid)
      if (invalidConfigs.length > 0) {
        console.error(chalk.red(`Prerequisites validation failed:\n ${JSON.stringify(invalidConfigs, null, 2)}`));
        throw new Error(`The following prerequisite configs did not validate:\n ${JSON.stringify(invalidConfigs, null, 2)}`)
      }

      for (const config of prerequisites) {
        const { coreParameters, parameters } = splitUserConfig(config);
        const plan = await plugin.plan({
          core: coreParameters,
          desired: parameters,
          isStateful: false,
          state: undefined,
        });

        const label = `${config.type}${config.name ? `.${config.name}` : ''}`;
        if (plan.operation === ResourceOperation.NOOP) {
          console.info(chalk.cyan(`Prerequisite already satisfied: ${label}`));
        } else {
          await plugin.apply({ planId: plan.planId });
          console.info(chalk.cyan(`Prerequisite installed: ${label}`));
        }
      }
    } finally {
      plugin.kill();
    }
  }

  /** Returns the resource types of the plugin */
  private static async initializeAndValidate(plugin: PluginProcess, configs: ResourceConfig[]): Promise<Set<string>> {
    console.info(chalk.cyan('Testing initialization...'))
    const initializeResult = await plugin.initialize();

    const unsupportedConfigs = configs.filter((c) =>
      !initializeResult.resourceDefinitions.some((rd) => rd.type === c.type)
    )
    if (unsupportedConfigs.length > 0) {
      throw new Error(`The plugin does not support the following configs supplied:\n ${JSON.stringify(unsupportedConfigs, null, 2)}\n Initialize result: ${JSON.stringify(initializeResult)}`)
    }

    console.info(chalk.cyan('Testing validate...'))
    const validate = await plugin.validate({
      configs: configs.map((c) => {
        const { coreParameters, parameters } = splitUserConfig(c)
        return { core: coreParameters, parameters };
      })
    });

    const invalidConfigs = validate.resourceValidations.filter((v) => !v.isValid)
    if (invalidConfigs.length > 0) {
      const invalidWithConfigs = invalidConfigs.map((v) => ({
        config: configs.find((c) => c.type === v.resourceType && (!v.resourceName || c.name === v.resourceName)),
        validation: v,
      }));
      throw new Error(`The following configs did not validate:\n ${JSON.stringify(invalidWithConfigs, null, 2)}`)
    }

    return new Set(initializeResult.resourceDefinitions.map((rd) => rd.type));
  }

  private static async validateExampleAndDefaultConfigs(
    plugin: PluginProcess,
    configs: ResourceConfig[],
    resourceTypes: Set<string>,
  ): Promise<void> {
    console.info(chalk.cyan('Validating examples and default config...'))
    const uniqueTypes = [...new Set(configs.map((c) => c.type))];

    const errors: string[] = [];

    for (const type of uniqueTypes) {
      const { defaultConfig, exampleConfigs } = (await plugin.getResourceInfo({ type })).registry ?? {};

      // Validate exampleConfigs — these should be fully valid configs
      const exampleEntries: Array<[string, Array<Record<string, unknown>>]> = [];
      if (exampleConfigs?.example1?.configs) exampleEntries.push(['exampleConfigs.example1', exampleConfigs.example1.configs as Array<Record<string, unknown>>]);
      if (exampleConfigs?.example2?.configs) exampleEntries.push(['exampleConfigs.example2', exampleConfigs.example2.configs as Array<Record<string, unknown>>]);

      for (const [label, exampleConfigList] of exampleEntries) {
        for (const [idx, exampleConfig] of exampleConfigList.entries()) {
          const configLabel = `resource '${type}' ${label}[${idx}]`;
          // Examples can include resources of other plugins (ex: installing a prerequisite): only this plugin can
          // validate its own
          if (!resourceTypes.has(exampleConfig.type as string)) {
            console.info(chalk.gray(`Skipping ${configLabel}: '${exampleConfig.type}' is not a resource of this plugin`));
            continue;
          }

          await this.validateSingleExampleConfig(plugin, configLabel, exampleConfig, errors);
        }
      }

      // Validate defaultConfig — partial config, so only warn on failure
      if (defaultConfig) {
        try {
          const validate = await plugin.validate({
            configs: [{ core: { type }, parameters: defaultConfig }]
          });
          const invalid = validate.resourceValidations.filter((v) => !v.isValid);
          if (invalid.length > 0) {
            console.warn(chalk.yellow(`Resource '${type}' defaultConfig failed validation (this may be expected for partial configs):\n${JSON.stringify(invalid, null, 2)}`));
          }
        } catch (error) {
          console.warn(chalk.yellow(`Resource '${type}' defaultConfig could not be validated: ${error}`));
        }
      }
    }

    if (errors.length > 0) {
      const message = errors.length === 1
        ? errors[0]
        : `Multiple example config validation failures:\n\n${errors.map((e, i) => `[${i + 1}] ${e}`).join('\n\n')}`;
      throw new Error(message);
    }
  }

  private static async validateSingleExampleConfig(
    plugin: PluginProcess,
    label: string,
    exampleConfig: Record<string, unknown>,
    errors: string[],
  ): Promise<void> {
    try {
      const { coreParameters, parameters } = splitUserConfig(exampleConfig as ResourceConfig);
      const validate = await plugin.validate({
        configs: [{ core: coreParameters, parameters }]
      });
      const invalid = validate.resourceValidations.filter((v) => !v.isValid);
      if (invalid.length > 0) {
        errors.push(`${label} failed validation:\nConfig: ${JSON.stringify(exampleConfig, null, 2)}\nErrors: ${JSON.stringify(invalid, null, 2)}`);
      }
    } catch (error) {
      errors.push(`${label} could not be validated:\nConfig: ${JSON.stringify(exampleConfig, null, 2)}\nError: ${error}`);
    }
  }

  private static async planConfigs(plugin: PluginProcess, configs: ResourceConfig[]): Promise<PlanResponseData[]> {
    const plans = [];
    for (const config of configs) {
      const { coreParameters, parameters } = splitUserConfig(config);
      plans.push(await plugin.plan({
        core: coreParameters,
        desired: parameters,
        isStateful: false,
        state: undefined,
      }));
    }

    return plans;
  }

  private static async applyPlans(plugin: PluginProcess, plans: PlanResponseData[]): Promise<void> {
    for (const plan of plans) {
      await plugin.apply({ planId: plan.planId });
    }
  }

  private static async runImportPhase(
    pluginPath: string,
    configs: ResourceConfig[],
    validateImport?: (importResults: (ImportResponseData['result'][0])[]) => Promise<void> | void,
  ): Promise<void> {
    const importPlugin = new PluginProcess(pluginPath);
    try {
      await importPlugin.initialize();
      console.info(chalk.cyan('Testing import...'))

      const importResults = [];
      for (const config of configs) {
        const { coreParameters, parameters } = splitUserConfig(config);
        importResults.push(await importPlugin.import({ core: coreParameters, parameters }));
      }

      if (validateImport) {
        await validateImport(importResults.map((r) => r.result[0]));
      }
    } finally {
      importPlugin.kill();
    }
  }

  private static async runModifyPhase(
    pluginPath: string,
    testModify: { modifiedConfigs: ResourceConfig[], validateModify?: (plans: PlanResponseData[]) => Promise<void> | void },
  ): Promise<void> {
    const modifyPlugin = new PluginProcess(pluginPath);

    try {
      await modifyPlugin.initialize();
      console.info(chalk.cyan('Testing modify...'))

      const modifyPlans = [];
      for (const config of testModify.modifiedConfigs) {
        const { coreParameters, parameters } = splitUserConfig(config);

        modifyPlans.push(await modifyPlugin.plan({
          core: coreParameters,
          desired: parameters,
          isStateful: false,
          state: undefined,
        }));
      }

      if (modifyPlans.some((p) => p.operation !== ResourceOperation.MODIFY)) {
        throw new Error(`Error while testing modify. Non-modify results were found in the plan:
${JSON.stringify(modifyPlans, null, 2)}`)
      }

      await this.applyPlans(modifyPlugin, modifyPlans);

      if (testModify.validateModify) {
        await testModify.validateModify(modifyPlans);
      }
    } finally {
      modifyPlugin.kill();
    }
  }

  /** Copies of the configs, with names added when there are several of a type (the caller's configs are kept) */
  private static addNamesToConfigs(configs: ResourceConfig[]): ResourceConfig[] {
    const configsWithNames = new Array<ResourceConfig>();

    const typeSet = new Set(configs.map((c) => c.type));
    for (const type of typeSet) {
      const sameTypeConfigs = configs.filter((c) => c.type === type);
      configsWithNames.push(...sameTypeConfigs.map((c, idx) => (
        sameTypeConfigs.length > 1 ? { ...c, name: c.name ?? idx.toString() } : { ...c }
      )));
    }

    return configsWithNames;
  }
}

