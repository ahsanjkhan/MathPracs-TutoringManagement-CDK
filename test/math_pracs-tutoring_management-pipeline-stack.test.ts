import * as cdk from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { MathPracsTutoringManagementPipelineStack } from '../lib/math_pracs-tutoring_management-pipeline-stack';

const PIPELINE_ACCOUNT = '786802935034';

const app = new cdk.App({ context: { 'aws:cdk:bundling-stacks': [] } });
const stack = new MathPracsTutoringManagementPipelineStack(app, 'MathPracsTutoringManagementPipelineStack', { env: { account: PIPELINE_ACCOUNT, region: 'us-east-1' } });
const template = Template.fromStack(stack);

interface RenderedAction {
  Name: string;
  ActionTypeId: { Category: string; Provider: string };
  InputArtifacts?: { Name: string }[];
  OutputArtifacts?: { Name: string }[];
  Configuration?: Record<string, unknown>;
}

interface RenderedStage {
  Name: string;
  Actions: RenderedAction[];
}

function findStages(): RenderedStage[] {
  const pipelines = Object.values(template.findResources('AWS::CodePipeline::Pipeline'));
  expect(pipelines).toHaveLength(1);
  return (pipelines[0] as any).Properties.Stages;
}

test('strips the Lambda bundles into a templates-only artifact in the Assets stage', () => {
  const assetsStage = findStages().find((stage) => stage.Name === 'Assets')!;
  const stripAssets = assetsStage.Actions.find((action) => action.Name === 'StripAssets')!;

  expect(stripAssets.ActionTypeId.Provider).toBe('CodeBuild');
  expect(stripAssets.InputArtifacts).toEqual([{ Name: 'Synth_Output' }]);
  expect(stripAssets.OutputArtifacts).toEqual([{ Name: 'Templates' }]);

  const projects = Object.values(template.findResources('AWS::CodeBuild::Project'));
  const buildSpecs = projects.map((project: any) => JSON.stringify(project.Properties.Source.BuildSpec));
  expect(buildSpecs.some((buildSpec) => buildSpec.includes('find . -maxdepth 1 -name \\\\\\"asset.*\\\\\\" -exec rm -rf {} +'))).toBe(true);
});

test('deploys Beta and Prod from the templates-only artifact', () => {
  const deployActions = findStages()
    .filter((stage) => stage.Name === 'Beta' || stage.Name === 'Prod')
    .flatMap((stage) => stage.Actions)
    .filter((action) => action.ActionTypeId.Provider === 'CloudFormation');

  expect(deployActions.length).toBeGreaterThanOrEqual(4);
  deployActions.forEach((action) => {
    expect(action.InputArtifacts ?? []).not.toContainEqual({ Name: 'Synth_Output' });
    Object.values(action.Configuration ?? {}).forEach((value) => {
      if (typeof value === 'string') {
        expect(value.startsWith('Synth_Output::')).toBe(false);
      }
    });
  });

  const changeSetActions = deployActions.filter((action) => action.InputArtifacts?.length);
  expect(changeSetActions.length).toBeGreaterThanOrEqual(2);
  changeSetActions.forEach((action) => {
    expect(action.InputArtifacts).toEqual([{ Name: 'Templates' }]);
    expect(action.Configuration!.TemplatePath).toMatch(/^Templates::assembly-MathPracsTutoringManagementPipelineStack-(Beta|Prod)\//);
  });
});

test('keeps publishing the Lambda bundles from the full synth output', () => {
  const assetsStage = findStages().find((stage) => stage.Name === 'Assets')!;
  const publishers = assetsStage.Actions.filter((action) => action.Name !== 'StripAssets');

  expect(publishers.length).toBeGreaterThan(0);
  publishers.forEach((action) => {
    expect(action.InputArtifacts).toEqual([{ Name: 'Synth_Output' }]);
  });
});
