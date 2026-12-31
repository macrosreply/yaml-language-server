import ebuilderComponentSchema from './ebuilder.component.schema.json' with { type: 'json' };
import ebuilderConfigsAppSchema from './ebuilder.configs.app.schema.json' with { type: 'json' };
import ebuilderConfigsConstantSchema from './ebuilder.configs.constant.schema.json' with { type: 'json' };
import ebuilderConfigsResourceSchema from './ebuilder.configs.resource.schema.json' with { type: 'json' };
import ebuilderConfigsSecuritySchema from './ebuilder.configs.security.schema.json' with { type: 'json' };
import ebuilderConfigsSqlSchema from './ebuilder.configs.sql.schema.json' with { type: 'json' };
import ebuilderConfigsTaskSchema from './ebuilder.configs.task.schema.json' with { type: 'json' };
import ebuilderConfigsUiSchema from './ebuilder.configs.ui.schema.json' with { type: 'json' };
import ebuilderLocaleSchema from './ebuilder.locale.schema.json' with { type: 'json' };

const schemas = {
  'ebuilder.component.schema.json': ebuilderComponentSchema,
  'ebuilder.configs.app.schema.json': ebuilderConfigsAppSchema,
  'ebuilder.configs.constant.schema.json': ebuilderConfigsConstantSchema,
  'ebuilder.configs.resource.schema.json': ebuilderConfigsResourceSchema,
  'ebuilder.configs.security.schema.json': ebuilderConfigsSecuritySchema,
  'ebuilder.configs.sql.schema.json': ebuilderConfigsSqlSchema,
  'ebuilder.configs.task.schema.json': ebuilderConfigsTaskSchema,
  'ebuilder.configs.ui.schema.json': ebuilderConfigsUiSchema,
  'ebuilder.locale.schema.json': ebuilderLocaleSchema,
};

export { schemas };
