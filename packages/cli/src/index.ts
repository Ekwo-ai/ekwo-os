/**
 * The CLI as a library.
 *
 * Exported so the tests can drive the same code paths a terminal would, and
 * so another tool can reuse the migration runner and the installation
 * sequence without shelling out.
 */

export { parseArgs, UsageError, type ParsedArgs } from './args.js';
export {
  adminHeaders,
  createAuthUser,
  findAuthUserByEmail,
  type AuthUser,
  type CreateAuthUser,
  type CreateAuthUserOptions,
  type FetchLike,
} from './auth.js';
export {
  availableCountries,
  bootstrap,
  claimInstance,
  countryCharts,
  countryLanguage,
  countryPack,
  installedPacks,
  schemaIsInstalled,
  type ChartChoice,
  type InstalledPack,
  type PackSummary,
  type BootstrapOptions,
  type BootstrapResult,
  type Step,
} from './bootstrap.js';
export { DEMO_SEED, migrationsDir, resolveBundleDir, seedDir } from './bundle.js';
export {
  OPERATOR_CHECKLIST,
  printOperatorChecklist,
  type OperatorInstruction,
} from './checklist.js';
export {
  CERTIFICATION_SCALE,
  describeCertification,
  needsWarning,
  rankOf,
  type Certification,
  type CertificationFacts,
} from './pack/certification.js';
export { describeFiling, filingReadiness, type FilingReadiness } from './pack/filing.js';
export {
  describePack,
  type DescribeOptions,
  type DescribedBankFormat,
  type DescribedBoundary,
  type DescribedCertification,
  type DescribedChart,
  type DescribedDeadline,
  type DescribedDeclaration,
  type DescribedEinvoicing,
  type DescribedFile,
  type DescribedInvoicing,
  type DescribedSaleTax,
  type DescribedStatement,
  type DescribedTaxes,
  type DescribedTaxBalance,
  type DescribedVatBalance,
  type PackDescription,
} from './pack/describe.js';
export {
  compileCorporateTaxSeed,
  compileFixedAssetsSeed,
  compileFrameworkPack,
  compileModuleSeeds,
  compilePack,
  frameworkSeedFileName,
  moduleSeedFileName,
  seedFileName,
  seedFileNames,
} from './pack/compile.js';
export {
  DEFAULT_CHART,
  GENERIC_PACK,
  declaredSeedSequences,
  listPacks,
  numberShapeRefusal,
  packsDir,
  parseCsv,
  readFrameworkPack,
  readPack,
  readSchema,
  repoRootDir,
  otherFormOf,
  resolveBoxRef,
  seedOutputDir,
  sourcesOf,
  vatRegime,
  PackError,
  type FrameworkManifest,
  type FrameworkPack,
  type Manifest,
  type Pack,
  type PackAccount,
  type PackChart,
  type PackPosting,
  type PackReport,
  type PackReportBox,
  type PackStatement,
  type PackStatementLine,
  type PackStatementRule,
  type PackTax,
  type PackCertification,
  type PackSource,
  type PackFixedAssets,
  type PackAssetCategory,
  type PackCorporateTax,
  type PackAnalysis,
  type PackAnalysisAggregate,
  type PackGolden,
  type PackGoldenCertificate,
  type PackGoldenContact,
  type PackGoldenDocument,
  type PackGoldenPayment,
  type PackNumberShape,
} from './pack/read.js';
export {
  CATEGORY_CODES,
  COMMON_SYSTEM,
  TREATMENT_CODES,
  taxCodes,
  type CodeIssue,
  type TaxCodes,
  type TreatmentCodes,
  type VatRegime,
} from './pack/vat-codes.js';
export {
  euVatScopeOf,
  parseSeedRows,
  parseTerritorySeed,
  readPackReferences,
  readTerritories,
  referenceIssues,
  territoryOf,
  territoryWithin,
  territoryWithinForTax,
  TerritoryError,
  type EuVatScope,
  type PackReference,
  type SeedRow,
  type Territory,
} from './pack/territories.js';
export { validate, type Issue } from './pack/schema.js';
export { REQUIRED_AGGREGATES, compileAnalysis, compileFrameworkAnalysis } from './pack/analysis.js';
export {
  packDiff,
  packStatus,
  packUpgrade,
  resolveCompany,
  type CompanyPackStatus,
  type PackChange,
  type PackStatusReport,
  type PackUpgradeResult,
  type UpgradeOptions,
} from './pack/upgrade.js';
export {
  allModuleMigrations,
  exposeSchemaNote,
  listModules,
  moduleMigrations,
  moduleSeeds,
  readModule,
  readModuleSchema,
  resolveModulesDir,
  ModuleError,
  type EkwoModule,
  type ModuleManifest,
} from './module/read.js';
export { applyModuleMigrations, moduleCommand, MODULE_FLAGS } from './commands/module.js';
export {
  companyCommand,
  COMPANY_FLAGS,
  readArchive,
  type ArchiveManifest,
  type ArchiveTable,
} from './commands/company.js';
export { snapshotRecommendation } from './commands/migrate.js';
export { SCHEMA_MIN } from './schema.js';
export { COMMANDS, help, run, version, type RunDeps } from './cli.js';
export {
  EXIT_ERROR,
  EXIT_OK,
  EXIT_REFUSED,
  EXIT_USAGE,
  classify,
  commandLabel,
  execute,
  setContext,
  setResult,
  type ErrorKind,
  type OutputContext,
  type OutputDocument,
  type OutputError,
} from './output.js';
export type { CommandDeps, Connector } from './context.js';
export { matchCompany } from './company.js';
export { IDENTITY_FLAGS, actAsUser, type Acting, type UserDeps } from './identity.js';
export {
  ENV_CONFIG_DIR,
  ENV_PROFILE,
  assertOutsideRepository,
  configDir,
  readProfiles,
  readSession,
  type Profile,
  type ProfilesFile,
  type StoredSession,
} from './profiles.js';
export { RestError, UserClient } from './rest.js';
export { AuthError, refreshSession, signIn } from './session.js';
export { CONFIG_FILE, readConfig, writeConfig, type EkwoConfig } from './config.js';
export {
  NoPoolerHostError,
  POOLER_GENERATIONS,
  hostOf,
  pickPoolerUrl,
  poolerCandidates,
  poolerUrl,
  projectRefFrom,
  supabaseUrlFor,
  withSsl,
  type Connection,
  type Probe,
} from './connection.js';
export {
  doctor,
  KEYS_BEYOND_ISSUER,
  KEYS_BEYOND_ISSUER_BEFORE_MIGRATION,
  type Check,
  type DoctorOptions,
  type DoctorReport,
  type KeyBeyondIssuer,
  type Severity,
} from './doctor.js';
export {
  compareCatalogue,
  describeDifferences,
  installedSections,
  readExpectedObjects,
  readGrants,
  resolveInventoryPath,
  InventoryError,
  type CatalogueComparison,
  type CategoryDiff,
  type ExpectedObjects,
  type ExpectedSchema,
  type ExpectedModule,
  type SectionComparison,
} from './inventory.js';
export {
  GRANT_ROLES,
  compareSection,
  describeFinding,
  describeGrants,
  type Difference,
  type GrantFinding,
  type GrantRole,
  type GrantedObject,
  type GrantsSection,
  type HeldBy,
  type QueryRows,
} from './grants.js';
export {
  applyMigration,
  applyMigrations,
  appliedVersions,
  ensureHistory,
  foreignNote,
  isEkwoVersion,
  listMigrations,
  migrationGap,
  parseMigrationFile,
  splitStatements,
  type Gap,
  type Migration,
} from './migrations.js';
export {
  DEFAULT_REGISTRY_URL,
  anyAdminId,
  announce,
  payloadFor,
  readInstance,
  register,
  registryUrl,
  unregister,
  type InstanceRow,
  type RegisterResult,
  type RegistrationPayload,
} from './registry.js';
export { applyDemoSeed, applySeed, applySeeds, listSeeds, type Seed } from './seeds.js';
export { asUser, connect, first, scalar, type SqlClient } from './sql.js';
export { status, syncSchemaVersion, type Status } from './status.js';
