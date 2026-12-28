import * as cdk from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { MathPracsTutoringManagementCdkStack } from '../lib/math_pracs-tutoring_management-cdk-stack';

const app = new cdk.App({ context: { 'aws:cdk:bundling-stacks': [] } });
const stack = new MathPracsTutoringManagementCdkStack(app, 'MathPracsTutoringManagementCdkStack', { env: { account: '655383751455', region: 'us-east-1' } });
const template = Template.fromStack(stack);

test('creates the default student phone numbers parameter with a placeholder and exports its name', () => {
  template.hasResourceProperties('AWS::SSM::Parameter', {
    Name: '/tutoring-api/default-student-phone-numbers',
    Type: 'String',
    Value: 'PLACEHOLDER',
  });
  template.hasOutput('DefaultStudentPhoneNumbersParameterName', {
    Export: { Name: 'MathPracs-DefaultStudentPhoneNumbers-Name' },
  });
});

test('lets the Tutoring Management Lambda read the default student phone numbers', () => {
  const [logicalId] = Object.keys(template.findResources('AWS::SSM::Parameter', { Properties: { Name: '/tutoring-api/default-student-phone-numbers' } }));

  template.hasResourceProperties('AWS::Lambda::Function', {
    Environment: { Variables: Match.objectLike({ TUTORING_DEFAULT_STUDENT_PHONE_NUMBERS_SSM_NAME: { Ref: logicalId } }) },
  });
  const statements = Object.values(template.findResources('AWS::IAM::Policy')).flatMap((policy: any) => policy.Properties.PolicyDocument.Statement);
  expect(statements.some((statement) => ([] as string[]).concat(statement.Action).includes('ssm:GetParameter') && JSON.stringify(statement.Resource).includes(logicalId))).toBe(true);
});
