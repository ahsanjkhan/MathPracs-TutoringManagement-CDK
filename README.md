### What Is This

This is the Infrastructure-as-Code for the MathPracs Tutoring Management API - a FastAPI-based serverless application that manages tutoring sessions, students, and integrates with Google APIs, Dropbox, and Discord.

### How Does It Work

This CDK stack creates:

1. **AWS CodePipeline** - Auto-deploys to Beta then Prod on merge into `main`
2. **AWS Lambda Function** - FastAPI application with Mangum adapter
3. **AWS API Gateway** - REST API with proxy integration
4. **AWS DynamoDB Tables** - Sessions (with a `summary-utcStart-index` index, used by the parent portal to find a student's sessions by exact title), CalendarListState, TutorsV2, TutorsMetadataV2, StudentsV2, StudentsMetadataV2, Transactions, TutorTransactions, BusinessInternalDebts, BusinessExpenses
5. **AWS Secrets Manager** - Google, Dropbox, Discord, and Groq API credentials
6. **AWS SSM Parameter Store** - Google Drive parent folder ID, Dropbox parent folder path, default student phone numbers
7. **AWS EventBridge Rules** - Triggers session sync every 3 minutes, Dropbox archive weekly
8. **AWS S3 Bucket** - Dropbox file archive (`mathpracs-dropbox-archive-<account-id>`)
9. **AWS CloudWatch Alarms** - One alarm, named after the Tutoring Management Lambda, that goes off when it reports any failure (not one per failure reason, because AWS charges for every alarm; the exact reason is in the Lambda's logs), repeated-failure alarms for invalid signatures (5+ in 15 minutes) and calendar doc attach failures (3+ in 15 minutes), a sync heartbeat alarm (no successful sync in 15 minutes), and a Lambda Errors alarm
10. **AWS SNS Topic + Alarm Notifier Lambda** - Posts alarms to the Discord `#backend-api` channel (`backend_api_channel_id`), with an SQS dead-letter queue for failed deliveries

### What Are The Components

AWS CodePipeline, AWS Lambda, AWS API Gateway, AWS DynamoDB, AWS Secrets Manager, AWS SSM Parameter Store, AWS EventBridge, AWS S3, AWS CloudWatch, AWS SNS, AWS SQS, Google API, Dropbox API, Discord API, Groq API.

### Multi-Account Pipeline

The pipeline deploys to **Beta** (655383751455) first, then **Prod** (786802935034). Both accounts are in `us-east-1`.

CodePipeline limits the input of a CloudFormation deploy step to 256 MB, and CDK Pipelines by default gives those steps the whole synth output, every bundled Lambda included. So a `StripAssets` step in the Assets stage copies the synth output without its `asset.*` bundles into a `Templates` artifact, and the Beta and Prod deploy steps read their templates from that; the Assets stage still uploads the bundles from the full synth output. This is the same design as MathPracsWebAppCDK's pipeline and the CDK proposal (https://github.com/aws/aws-cdk/issues/9917, https://github.com/aws/aws-cdk/pull/38954); if CDK ships it as a `templateOnlyDeployArtifact` setting, switch to that. The unit tests (`npm test`) check the deploy steps never read the full synth output; the pipeline runs them before `cdk synth` and stops before Beta if any fail.

### How To Deploy

Raising a Pull Request for commits on a feature branch, getting it approved, and squashing and merging into `main` on either this repo or [MathPracs-TutoringManagement-API](https://github.com/ahsanjkhan/MathPracs-TutoringManagement-API) automatically triggers the CodePipeline, which runs CDK synth and deploys to Beta then Prod.

#### First-Time Setup (New AWS Account)

1. **Install Node.js** (version 20), **AWS CLI**, and **Finch** (`brew install finch && finch vm init && finch vm start`)

2. **Bootstrap CDK in the new account** (with new account creds exported):
   ```bash
   npx cdk bootstrap aws://<NEW_ACCOUNT_ID>/us-east-1 \
     --trust <PIPELINE_ACCOUNT_ID> \
     --cloudformation-execution-policies arn:aws:iam::aws:policy/AdministratorAccess
   ```

3. **Connect GitHub to the pipeline account** (with pipeline/prod account creds exported). Done once per pipeline account and shared by every MathPracs pipeline, so skip it if `/mathpracs/github-connection-arn` already exists:
   - AWS Console → **Developer Tools → Settings → Connections → Create connection** → GitHub, name it `MathPracs-GitHub-Connection`, and install the AWS Connector for GitHub app with access to the MathPracs repos. Wait until its status is **Available**.
   - Store its ARN where the pipeline stacks read it:
     ```bash
     aws ssm put-parameter --name /mathpracs/github-connection-arn --type String --value <CONNECTION_ARN>
     ```

4. **Deploy the pipeline stack** (with pipeline/prod account creds exported):
   ```bash
   npm install
   CDK_DOCKER=finch npx cdk deploy MathPracsTutoringManagementPipelineStack
   ```

After this, all future changes are deployed automatically via the pipeline.

#### Post-Deploy: Populate Secrets

Run these in each account (Beta and Prod) with that account's credentials exported. The Discord IDs come from the channels and categories created in **Out-of-Code Setup → Discord Bot** below:

```bash
# Google credentials
aws secretsmanager update-secret --secret-id tutoring-api/google-credentials-cdk \
  --secret-string '{"client_id":"...","client_secret":"...","refresh_token":"..."}'

# Dropbox credentials
aws secretsmanager update-secret --secret-id tutoring-api/dropbox-credentials-cdk \
  --secret-string '{"app_key":"...","app_secret":"...","refresh_token":"..."}'

# Discord credentials
aws secretsmanager update-secret --secret-id tutoring-api/discord-credentials-cdk \
  --secret-string '{"bot_token":"...","application_id":"...","public_key":"...","guild_id":"...","bot_id":"...","session_feedback_channel_id":"...","muaz_student_payment_channel_id":"...","ahsan_student_payment_channel_id":"...","tutor_payment_channel_id":"...","payment_reminders_channel_id":"...","session_reminders_channel_id":"...","backend_api_channel_id":"...","Tutors-Chats_category_id":"...","Dropbox-Notifs_category_id":"...","Session-Feedbacks_category_id":"...","Session-Reminders_category_id":"...","Payment-Summaries_category_id":"..."}'

# Groq credentials
aws secretsmanager update-secret --secret-id tutoring-api/groq-credentials-cdk \
  --secret-string '{"api_key":"..."}'
```

#### Post-Deploy: Populate SSM Parameters

```bash
aws ssm put-parameter --name /tutoring-api/parent-drive-folder-id \
  --value "<GOOGLE_DRIVE_FOLDER_ID>" --type String --overwrite

aws ssm put-parameter --name /tutoring-api/dropbox-parent-folder \
  --value "<DROPBOX_FOLDER_PATH>" --type String --overwrite

aws ssm put-parameter --name /tutoring-api/default-student-phone-numbers \
  --value "<1XXXXXXXXXX>,<1XXXXXXXXXX>" --type String --overwrite
```

The default student phone numbers are added to every new student with session reminders on, so they get that student's texts and can see the student in the student portal. Session Reminders also reads them, to alarm when a student has no other number. They stay out of the code because the repos are public. The Tutoring Management Lambda keeps SSM values in memory, so fill these in before the first student is onboarded.

#### Out-of-Code Setup (Per Account)

These steps are done outside of CDK/code and must be performed manually for each environment:

1. **Google Cloud Project**
    - Create a project at https://console.cloud.google.com
    - Enable: Calendar API, Drive API, Docs API, Meet API
    - OAuth consent screen: set publishing status to **In production** (refresh tokens from Testing mode expire after 7 days)
    - Create an OAuth 2.0 Client ID of type **Desktop app** → `client_id`, `client_secret`
    - Get the refresh token (from MathPracs-TutoringManagement-API, after `pip install -r requirements-local.txt`):
      ```
      python -m scripts.get_google_refresh_token
      ```
      Enter the Desktop client ID and secret, then sign in in the browser with the Google account whose calendars the API syncs. It requests these scopes: `calendar`, `calendar.events`, `documents`, `drive.file`, `meetings.space.created`. The printed value is `refresh_token`.
    - Create a Google Drive folder for student docs (folder ID goes in SSM)

2. **Dropbox App**
    - Create app at https://www.dropbox.com/developers/apps (Scoped access, Full Dropbox)
    - Enable permissions: `account_info.read`, `files.metadata.read`, `files.metadata.write`, `files.content.read`, `files.content.write`, `sharing.read`, `sharing.write`, `file_requests.read`, `file_requests.write`
    - Get refresh token:
      ```
      # 1. Visit (replace APP_KEY):
      https://www.dropbox.com/oauth2/authorize?client_id=APP_KEY&response_type=code&token_access_type=offline
      
      # 2. Exchange code for refresh token:
      curl -s -X POST https://api.dropboxapi.com/oauth2/token \
        -d code=AUTH_CODE -d grant_type=authorization_code \
        -d client_id=APP_KEY -d client_secret=APP_SECRET | python3 -m json.tool
      ```
    - Create a folder in Dropbox for student uploads (path goes in SSM)
    - Set webhook URL: `https://<API_GATEWAY_URL>/prod/dropbox/webhook`

3. **Discord Bot**
    - Create application at https://discord.com/developers/applications
    - Save: Bot Token, Application ID, Public Key
    - Invite bot to server: `https://discord.com/oauth2/authorize?client_id=APP_ID&scope=bot%20applications.commands&permissions=8`
    - Set Interactions Endpoint URL: `https://<API_GATEWAY_URL>/prod/discord/interactions`
    - Grant bot's role Administrator permission in Server Settings → Roles
    - Create these private channels and save their IDs in the Discord secret:
        - `session-feedbacks` (under Follow-Ups category) → `session_feedback_channel_id`
        - `ahsan-payment-students` (under Payment Reminders category) → `ahsan_student_payment_channel_id`
        - `muaz-payment-students` (under Payment Reminders category) → `muaz_student_payment_channel_id`
        - `payment-tutors` (under Payment Reminders category) → `tutor_payment_channel_id`
        - `payment-reminders` (under Dev Discussions category) → `payment_reminders_channel_id`
        - `session-reminders` (under Dev Discussions category) → `session_reminders_channel_id`
        - `backend-api` (under Dev Discussions category) → `backend_api_channel_id`
    - Create these categories and save their IDs in the Discord secret:
        - Tutors-Chats → `Tutors-Chats_category_id`
        - Dropbox Notifs → `Dropbox-Notifs_category_id`
        - Session-Feedbacks → `Session-Feedbacks_category_id`
        - Session Reminders → `Session-Reminders_category_id`
        - Payment_Summary → `Payment-Summaries_category_id`
    - Ensure Admin role has Administrator permission toggled ON
    - Register slash commands (from MathPracs-TutoringManagement-API): `python3 -m scripts.register_discord_commands`. Re-run it in each account after any slash command is added or changed; it creates or updates commands one by one and never deletes existing ones.

4. **Groq**
    - Create account at https://console.groq.com
    - Generate API key

#### Manual Deployments (Avoid if possible)
1. Make changes on feature branch.
2. Commit those changes and raise Pull Request as usual.
3. Deploy the changes directly:
   ```bash
   CDK_DOCKER=finch npx cdk deploy MathPracsTutoringManagementCdkStack
   ```

### Useful Commands

- `CDK_DOCKER=finch npx cdk diff` - Compare deployed stack with current state
- `CDK_DOCKER=finch npx cdk synth` - Emit the synthesized CloudFormation template
- `CDK_DOCKER=finch npx cdk deploy` - Deploy with Finch Docker support
- `CDK_DOCKER=finch npx cdk destroy` - Destroy the stack # DANGEROUS!!
- `finch vm status` - See Finch VM Status
- `finch vm stop` - Stop Finch VM

### Stack Dependencies

This stack exports resources consumed by other stacks:
- **MathPracsPaymentRemindersCDK**: Sessions, StudentsV2, StudentsMetadataV2, TutorsV2, TutorsMetadataV2, Transactions, TutorTransactions, BusinessInternalDebts, BusinessExpenses DynamoDB Tables, Discord API Secrets
- **MathPracsSessionRemindersCDK**: Sessions, StudentsV2, StudentsMetadataV2, TutorsV2, TutorsMetadataV2 DynamoDB Tables, Discord API Secrets, the default student phone numbers SSM Parameter
- **MathPracsWebAppCDK**: Sessions (its `summary-utcStart-index`), StudentsV2, StudentsMetadataV2, TutorsV2, TutorsMetadataV2, Transactions DynamoDB Tables, Discord API Secrets. It only reads them, except that it updates StudentsMetadataV2's `lateCancellationsUsed` when a parent uses a courtesy cancel in the parent portal

### EventBridge Automation

The stack includes EventBridge rules that:
- Trigger `/sync/sessions` every 3 minutes to keep tutoring data synchronized with Google Calendar
- Archive Dropbox files to S3 every Sunday at midnight Central
