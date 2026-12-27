import * as cdk from 'aws-cdk-lib';
import * as ssm from 'aws-cdk-lib/aws-ssm';
import * as codepipeline from 'aws-cdk-lib/pipelines';
import { Construct } from 'constructs';
import { MathPracsTutoringManagementStage } from './math_pracs-tutoring_management-stage';

const GITHUB_OWNER = 'ahsanjkhan';
const CDK_REPO = 'MathPracs-TutoringManagement-CDK';
const API_REPO = 'MathPracs-TutoringManagement-API';
const MAIN_BRANCH = 'main';
const SYNTH_ACTION_NAME = 'Synth';
const ASSETS_STAGE_NAME = 'Assets';
const STRIP_ASSETS_ACTION_NAME = 'StripAssets';
const TEMPLATES_ARTIFACT_NAME = 'Templates';
const CLOUDFORMATION_PROVIDER = 'CloudFormation';

export class MathPracsTutoringManagementPipelineStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    const connectionArn = ssm.StringParameter.valueForStringParameter(
      this, '/mathpracs/github-connection-arn'
    );

    const cdkSource = codepipeline.CodePipelineSource.connection(
      `${GITHUB_OWNER}/${CDK_REPO}`, MAIN_BRANCH,
      { connectionArn, triggerOnPush: true }
    );

    const apiSource = codepipeline.CodePipelineSource.connection(
      `${GITHUB_OWNER}/${API_REPO}`, MAIN_BRANCH,
      { connectionArn, triggerOnPush: true }
    );

    const pipeline = new codepipeline.CodePipeline(this, 'Pipeline', {
      pipelineName: 'MathPracsTutoringManagementPipeline',
      pipelineType: cdk.aws_codepipeline.PipelineType.V2,
      crossAccountKeys: true,
      synth: new codepipeline.ShellStep('Synth', {
        input: cdkSource,
        additionalInputs: {
          [`../${API_REPO}`]: apiSource,
        },
        commands: [
          'npm ci',
          'npm test',
          'npx cdk synth',
        ],
      }),
    });

    pipeline.addStage(new MathPracsTutoringManagementStage(this, 'Beta', {
      env: { account: '655383751455', region: 'us-east-1' },
    }));

    pipeline.addStage(new MathPracsTutoringManagementStage(this, 'Prod', {
      env: { account: '786802935034', region: 'us-east-1' },
    }));

    pipeline.buildPipeline();
    this.deployFromTemplatesOnly(pipeline.pipeline);
  }

  private deployFromTemplatesOnly(codePipeline: cdk.aws_codepipeline.Pipeline): void {
    const synthAction = codePipeline.stages.flatMap((stage) => stage.actions).find((action) => action.actionProperties.actionName === SYNTH_ACTION_NAME);
    const synthOutput = synthAction!.actionProperties.outputs![0];
    const templates = new cdk.aws_codepipeline.Artifact(TEMPLATES_ARTIFACT_NAME);

    const stripAssetsProject = new cdk.aws_codebuild.PipelineProject(this, STRIP_ASSETS_ACTION_NAME, {
      buildSpec: cdk.aws_codebuild.BuildSpec.fromObject({
        version: '0.2',
        phases: {
          build: {
            commands: ['find . -maxdepth 1 -name "asset.*" -exec rm -rf {} +'],
          },
        },
        artifacts: {
          files: ['**/*'],
        },
      }),
    });

    codePipeline.stages.find((stage) => stage.stageName === ASSETS_STAGE_NAME)!.addAction(new cdk.aws_codepipeline_actions.CodeBuildAction({
      actionName: STRIP_ASSETS_ACTION_NAME,
      project: stripAssetsProject,
      input: synthOutput,
      outputs: [templates],
    }));

    const cfnPipeline = codePipeline.node.defaultChild as cdk.aws_codepipeline.CfnPipeline;
    const synthArtifactName = synthOutput.artifactName!;
    const synthArtifactPrefix = `${synthArtifactName}::`;
    const renderedStages = cfnPipeline.stages;
    const deployStagesFromTemplates: cdk.IResolvable = {
      creationStack: [],
      toString: () => TEMPLATES_ARTIFACT_NAME,
      resolve: (context: cdk.IResolveContext) => (context.resolve(renderedStages) as cdk.aws_codepipeline.CfnPipeline.StageDeclarationProperty[]).map((stage) => ({
        ...stage,
        actions: (stage.actions as cdk.aws_codepipeline.CfnPipeline.ActionDeclarationProperty[]).map((action) => {
          const actionTypeId = action.actionTypeId as cdk.aws_codepipeline.CfnPipeline.ActionTypeIdProperty;
          const inputArtifacts = (action.inputArtifacts ?? []) as cdk.aws_codepipeline.CfnPipeline.InputArtifactProperty[];
          if (actionTypeId.provider !== CLOUDFORMATION_PROVIDER || !inputArtifacts.some((input) => input.name === synthArtifactName)) {
            return action;
          }
          const configuration = Object.fromEntries(Object.entries(action.configuration as Record<string, unknown>).map(([key, value]) => [
            key,
            typeof value === 'string' && value.startsWith(synthArtifactPrefix) ? `${TEMPLATES_ARTIFACT_NAME}::${value.slice(synthArtifactPrefix.length)}` : value,
          ]));
          return { ...action, inputArtifacts: [{ name: TEMPLATES_ARTIFACT_NAME }], configuration };
        }),
      })),
    };
    cfnPipeline.stages = deployStagesFromTemplates;
  }
}
