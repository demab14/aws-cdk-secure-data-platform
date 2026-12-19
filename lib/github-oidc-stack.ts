import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as iam from 'aws-cdk-lib/aws-iam';

export interface GithubOidcStackProps extends cdk.StackProps {
  githubRepo: string; // "owner/repo"
}

/**
 * LAB 6 - GitHub Actions deploys with OIDC (no long-lived AWS keys in GitHub).
 *
 * The role can only be assumed by workflows in ONE repo, and only from the main
 * branch or pull requests. It can only assume the CDK bootstrap roles,
 * so it can't do anything CDK itself couldn't.
 *
 * Skip this stack if your account already has the GitHub OIDC provider -
 * import it with OpenIdConnectProvider.fromOpenIdConnectProviderArn instead.
 */
export class GithubOidcStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: GithubOidcStackProps) {
    super(scope, id, props);

    // Reuse the account's existing GitHub OIDC provider if one is passed in
    // (-c githubOidcProviderArn=...); an account can only have one per URL.
    const existingArn: string | undefined = this.node.tryGetContext('githubOidcProviderArn');
    const provider = existingArn
      ? iam.OpenIdConnectProvider.fromOpenIdConnectProviderArn(this, 'GithubProvider', existingArn)
      : new iam.OpenIdConnectProvider(this, 'GithubProvider', {
          url: 'https://token.actions.githubusercontent.com',
          clientIds: ['sts.amazonaws.com'],
        });

    const role = new iam.Role(this, 'GithubDeployRole', {
      roleName: 'cclab-github-deploy',
      maxSessionDuration: cdk.Duration.hours(1),
      assumedBy: new iam.WebIdentityPrincipal(provider.openIdConnectProviderArn, {
        StringEquals: { 'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com' },
        StringLike: {
          'token.actions.githubusercontent.com:sub': [
            `repo:${props.githubRepo}:ref:refs/heads/main`,
            `repo:${props.githubRepo}:pull_request`,
            // Jobs that use a GitHub environment present this subject instead of the branch ref
            `repo:${props.githubRepo}:environment:lab`,
          ],
        },
      }),
    });

    // CDK v2 deploys by assuming its bootstrap roles - that's all this role needs.
    role.addToPolicy(new iam.PolicyStatement({
      actions: ['sts:AssumeRole'],
      resources: [`arn:aws:iam::${this.account}:role/cdk-*`],
    }));

    new cdk.CfnOutput(this, 'GithubDeployRoleArn', { value: role.roleArn });
  }
}
